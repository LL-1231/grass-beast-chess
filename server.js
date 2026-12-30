'use strict';

/*
 * 草丛斗兽棋 · 本地静态服务器 + WebSocket 在线对战服务器
 * ------------------------------------------------------------
 * - 静态资源：index.html / styles.css / js/*（零构建）
 * - 在线对战：ws://<host>/ws
 * - 服务端权威：完整棋盘只保存在服务器，下发给客户端的只有公开信息
 *   （未翻开的棋子只显示 { revealed: false }，不含阵营与种类）。
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');
const E = require('./js/engine.js');

const ROOT = __dirname;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2'
};

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混淆的 I / O / 0 / 1
const ROOM_CODE_LENGTH = 4;

const DEFAULTS = {
  host: process.env.HOST || '0.0.0.0',
  port: Number(process.env.PORT) || 4173,
  reconnectGraceMs: Number(process.env.RECONNECT_GRACE_MS) || 45000,
  roomTtlMs: Number(process.env.ROOM_TTL_MS) || 2 * 60 * 60 * 1000,
  heartbeatMs: 30000,
  maxRooms: 2000,
  maxPayload: 8 * 1024
};

/* --------------------------------------------------------------------------
 * 公开视图与序列化
 * ------------------------------------------------------------------------ */

function publicState(game) {
  return {
    board: game.board.map(function (piece) {
      if (!piece) return null;
      if (!piece.revealed) return { revealed: false };
      return {
        revealed: true,
        owner: piece.owner,
        kind: piece.kind,
        name: piece.name,
        emoji: piece.emoji,
        rank: piece.rank
      };
    }),
    turn: game.turn,
    firstPlayer: game.firstPlayer,
    status: game.status,
    winner: game.winner,
    reason: game.reason,
    ply: game.ply
  };
}

function publicPiece(piece) {
  if (!piece || !piece.revealed) return null;
  return {
    owner: piece.owner,
    kind: piece.kind,
    name: piece.name,
    emoji: piece.emoji,
    rank: piece.rank
  };
}

function serializeAction(action, ply) {
  const out = { type: action.type, by: action.by, ply: ply };
  if (action.type === 'reveal') {
    out.index = action.index;
    out.cell = action.cell;
    out.piece = publicPiece(action.piece);
  } else if (action.type === 'move' || action.type === 'capture' || action.type === 'clash') {
    out.from = action.from;
    out.to = action.to;
    out.fromCell = action.fromCell;
    out.toCell = action.toCell;
    out.piece = publicPiece(action.piece);
    if (action.captured) out.captured = publicPiece(action.captured);
    if (action.type === 'clash') out.clash = true;
  } else if (action.type === 'surrender') {
    out.winner = action.winner;
  }
  return out;
}

function normalizeCode(raw) {
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

function isValidCode(code) {
  return /^[A-Z0-9]{4}$/.test(code);
}

/* --------------------------------------------------------------------------
 * 静态文件服务
 * ------------------------------------------------------------------------ */

function sendHttp(res, status, body, headers) {
  res.writeHead(status, Object.assign({
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store'
  }, headers || {}));
  res.end(body);
}

function handleStaticRequest(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendHttp(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch (err) {
    sendHttp(res, 400, 'Bad Request');
    return;
  }

  if (pathname === '/') pathname = '/index.html';

  const filePath = path.resolve(ROOT, '.' + pathname);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    sendHttp(res, 403, 'Forbidden');
    return;
  }
  // 只暴露前端资源，避免把 server.js、测试、依赖或隐藏文件暴露出去
  const relative = path.relative(ROOT, filePath);
  const parts = relative.split(path.sep);
  const isFrontendAsset = relative === 'index.html' || relative === 'styles.css' ||
    (parts.length > 1 && (parts[0] === 'js' || parts[0] === 'assets') &&
      parts.every(function (part) { return part && !part.startsWith('.'); }));
  if (!isFrontendAsset) {
    sendHttp(res, 404, 'Not Found');
    return;
  }

  fs.stat(filePath, function (statErr, stat) {
    if (statErr || !stat.isFile()) {
      sendHttp(res, 404, 'Not Found');
      return;
    }

    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.on('error', function () {
      if (!res.headersSent) sendHttp(res, 500, 'Internal Server Error');
      else res.destroy();
    });
    stream.pipe(res);
  });
}

/* --------------------------------------------------------------------------
 * 在线对战服务器
 * ------------------------------------------------------------------------ */

function createGameServer(options) {
  const cfg = Object.assign({}, DEFAULTS, options || {});
  const rooms = new Map();

  const httpServer = http.createServer(handleStaticRequest);
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: cfg.maxPayload
  });

  const api = {
    rooms: rooms,
    httpServer: httpServer,
    wss: wss,
    // 可在测试中替换，用于构造确定性棋盘；默认使用真实随机。
    gameFactory: typeof cfg.createGame === 'function' ? cfg.createGame : function () { return E.createGame(); }
  };

  /* ---------------------- 小工具 ---------------------- */

  function now() {
    return Date.now();
  }

  function send(ws, message) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(message));
    } catch (err) {
      /* 忽略发送失败，close 事件会负责断线处理 */
    }
  }

  function sendError(ws, code, message, context) {
    send(ws, { type: 'error', code: code, message: message, context: context || null });
  }

  function generateRoomCode() {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
        code += ROOM_CODE_ALPHABET[crypto.randomInt(0, ROOM_CODE_ALPHABET.length)];
      }
      if (!rooms.has(code)) return code;
    }
    throw new Error('无法生成房间码');
  }

  function makeSeat(token, ws) {
    return {
      token: token,
      ws: ws || null,
      connected: Boolean(ws),
      disconnectTimer: null,
      disconnectDeadline: null
    };
  }

  function attachSocket(room, seat, side, ws) {
    cancelSeatDisconnect(seat);
    seat.ws = ws;
    seat.connected = true;
    ws.meta = { roomCode: room.code, side: side, token: seat.token };
  }

  function clearSeatTimer(seat) {
    if (seat && seat.disconnectTimer) {
      clearTimeout(seat.disconnectTimer);
      seat.disconnectTimer = null;
    }
  }

  function cancelSeatDisconnect(seat) {
    clearSeatTimer(seat);
    if (seat) seat.disconnectDeadline = null;
  }

  function buildPlayers(room) {
    function info(side) {
      const seat = room.seats[side];
      if (!seat) return null;
      return {
        connected: seat.connected,
        rematch: Boolean(room.rematchVotes[side]),
        disconnectDeadline: seat.disconnectDeadline || null
      };
    }
    return { red: info('red'), blue: info('blue') };
  }

  function makeSnapshot(room) {
    return {
      code: room.code,
      gameId: room.gameId,
      phase: room.phase,
      state: publicState(room.game),
      summary: E.getSummary(room.game),
      history: room.history.slice(),
      outcome: room.outcome,
      players: buildPlayers(room),
      serverTime: now()
    };
  }

  function broadcastRaw(room, message, excludeWs) {
    ['red', 'blue'].forEach(function (side) {
      const seat = room.seats[side];
      if (!seat || !seat.ws || seat.ws === excludeWs) return;
      send(seat.ws, message);
    });
  }

  function broadcastRoomUpdate(room) {
    broadcastRaw(room, {
      type: 'room_update',
      code: room.code,
      gameId: room.gameId,
      phase: room.phase,
      players: buildPlayers(room),
      serverTime: now()
    });
  }

  function broadcastGameState(room, action, excludeWs) {
    const snap = makeSnapshot(room);
    const message = Object.assign({ type: 'game_state', action: action || null }, snap);
    broadcastRaw(room, message, excludeWs);
  }

  function cleanupRoom(room) {
    if (!rooms.has(room.code)) return;
    rooms.delete(room.code);
    ['red', 'blue'].forEach(function (side) {
      const seat = room.seats[side];
      if (!seat) return;
      clearSeatTimer(seat);
      if (seat.ws && seat.ws.meta && seat.ws.meta.roomCode === room.code) {
        seat.ws.meta = null;
      }
      seat.connected = false;
      seat.ws = null;
      seat.disconnectDeadline = null;
    });
  }

  /* ---------------------- 房间与对局生命周期 ---------------------- */

  function startNewGame(room) {
    room.gameId += 1;
    room.game = api.gameFactory();
    room.phase = 'playing';
    room.outcome = null;
    room.history = [];
    room.rematchVotes = { red: false, blue: false };
    room.lastActivity = now();
  }

  function createRoom(ws) {
    const code = generateRoomCode();
    const room = {
      code: code,
      createdAt: now(),
      lastActivity: now(),
      gameId: 0,
      game: api.gameFactory(), // 等待界面预览用；正式对局在对手加入后重新洗牌
      phase: 'waiting',
      outcome: null,
      history: [],
      rematchVotes: { red: false, blue: false },
      seats: { red: makeSeat(crypto.randomUUID(), ws), blue: null }
    };
    rooms.set(code, room);
    attachSocket(room, room.seats.red, 'red', ws);
    return room;
  }

  function scheduleDisconnectClose(room, side) {
    const seat = room.seats[side];
    if (!seat) return;
    clearSeatTimer(seat);
    const ms = Math.max(20, cfg.reconnectGraceMs);
    seat.disconnectDeadline = now() + ms;
    seat.disconnectTimer = setTimeout(function () {
      seat.disconnectTimer = null;
      if (!rooms.has(room.code)) return;
      if (seat.connected) return;
      closeRoomForLeave(room, side, { explicit: false, silent: true });
    }, ms);
    if (typeof seat.disconnectTimer.unref === 'function') seat.disconnectTimer.unref();
  }

  /**
   * 有玩家主动离开或掉线超时：解散房间，并通知另一方。
   * 如果当时对局正在进行，另一方以“对方弃权/掉线”获胜。
   */
  function closeRoomForLeave(room, leavingSide, opts) {
    if (!rooms.has(room.code)) return;
    const options = opts || {};
    const code = room.code;
    const otherSide = E.otherPlayer(leavingSide);
    const otherSeat = room.seats[otherSide];
    const leavingSeat = room.seats[leavingSide];
    const wasPlaying = room.phase === 'playing' && room.game.status === 'playing';
    let finalPayload = null;

    if (wasPlaying) {
      const finished = {
        board: room.game.board.slice(),
        turn: otherSide,
        firstPlayer: room.game.firstPlayer,
        status: 'finished',
        winner: otherSide,
        reason: 'forfeit',
        ply: room.game.ply
      };
      room.game = finished;
      room.phase = 'finished';
      room.outcome = { winner: otherSide, reason: 'forfeit' };
      finalPayload = {
        gameId: room.gameId,
        state: publicState(finished),
        summary: E.getSummary(finished),
        history: room.history.slice(),
        outcome: room.outcome
      };
    }

    if (otherSeat && otherSeat.ws) {
      send(otherSeat.ws, {
        type: 'room_closed',
        code: code,
        reason: options.explicit ? 'opponent_left' : 'opponent_disconnected',
        message: wasPlaying
          ? (options.explicit ? '对方已离开对局，本局判你获胜' : '对方长时间掉线，本局判你获胜')
          : (options.explicit ? '对方已离开房间，房间已解散' : '对方长时间掉线，房间已解散'),
        final: finalPayload
      });
    }

    if (leavingSeat && leavingSeat.ws && !options.silent) {
      send(leavingSeat.ws, {
        type: 'left',
        code: code,
        message: wasPlaying ? '你已退出对局' : '你已退出房间'
      });
    }

    cleanupRoom(room);
  }

  function leaveCurrentRoom(ws) {
    const meta = ws.meta;
    if (!meta) {
      send(ws, { type: 'left', code: null, message: '你不在任何房间中' });
      return;
    }
    const room = rooms.get(meta.roomCode);
    ws.meta = null;
    if (!room) {
      send(ws, { type: 'left', code: meta.roomCode, message: '房间已解散' });
      return;
    }
    closeRoomForLeave(room, meta.side, { explicit: true, silent: false });
  }

  function handleSocketClose(ws) {
    const meta = ws.meta;
    ws.meta = null;
    if (!meta) return;
    const room = rooms.get(meta.roomCode);
    if (!room) return;
    const seat = room.seats[meta.side];
    if (!seat) return;
    // 已经被新连接替换，或不是当前绑定的连接：忽略
    if (seat.ws && seat.ws !== ws) return;

    seat.ws = null;
    seat.connected = false;
    room.lastActivity = now();
    scheduleDisconnectClose(room, meta.side);
    // 通知仍在线的另一方：对手掉线、对局暂停等待重连
    const otherSeat = room.seats[E.otherPlayer(meta.side)];
    if (otherSeat && otherSeat.ws) {
      broadcastRoomUpdate(room);
    }
  }

  /* ---------------------- 消息处理 ---------------------- */

  function handleCreateRoom(ws) {
    if (ws.meta) {
      sendError(ws, 'ALREADY_IN_ROOM', '你已经在房间中，请先退出当前房间', 'create_room');
      return;
    }
    if (rooms.size >= cfg.maxRooms) {
      sendError(ws, 'SERVER_BUSY', '当前房间数量已达上限，请稍后再试', 'create_room');
      return;
    }
    const room = createRoom(ws);
    send(ws, Object.assign({
      type: 'room_joined',
      token: room.seats.red.token,
      side: 'red',
      resumed: false
    }, makeSnapshot(room)));
  }

  function handleJoinRoom(ws, msg) {
    if (ws.meta) {
      sendError(ws, 'ALREADY_IN_ROOM', '你已经在房间中，请先退出当前房间', 'join_room');
      return;
    }
    const code = normalizeCode(msg.code);
    if (!isValidCode(code)) {
      sendError(ws, 'INVALID_CODE', '请输入 4 位房间码', 'join_room');
      return;
    }
    const room = rooms.get(code);
    if (!room) {
      sendError(ws, 'ROOM_NOT_FOUND', '没有找到这个房间，请检查房间码', 'join_room');
      return;
    }
    if (room.seats.blue) {
      sendError(ws, 'ROOM_FULL', '房间已满，对局正在进行中', 'join_room');
      return;
    }

    // 蓝方加入：正式开局（重新随机洗牌），红方仍为先手
    const blueSeat = makeSeat(crypto.randomUUID(), ws);
    room.seats.blue = blueSeat;
    attachSocket(room, blueSeat, 'blue', ws);
    startNewGame(room);

    send(ws, Object.assign({
      type: 'room_joined',
      token: blueSeat.token,
      side: 'blue',
      resumed: false
    }, makeSnapshot(room)));
    // 只通知红方新对局开始；蓝方已通过 room_joined 获取完整状态
    broadcastGameState(room, null, ws);
  }

  function handleResumeRoom(ws, msg) {
    if (ws.meta) {
      sendError(ws, 'ALREADY_IN_ROOM', '当前连接已经在房间中', 'resume_room');
      return;
    }
    const code = normalizeCode(msg.code);
    const token = typeof msg.token === 'string' ? msg.token : '';
    if (!isValidCode(code)) {
      sendError(ws, 'INVALID_CODE', '房间码格式不正确', 'resume_room');
      return;
    }
    const room = rooms.get(code);
    if (!room) {
      sendError(ws, 'ROOM_NOT_FOUND', '房间不存在或已解散', 'resume_room');
      return;
    }
    let side = null;
    if (room.seats.red && room.seats.red.token === token) side = 'red';
    else if (room.seats.blue && room.seats.blue.token === token) side = 'blue';
    if (!side) {
      sendError(ws, 'INVALID_TOKEN', '无法恢复座位，请重新加入房间', 'resume_room');
      return;
    }
    const seat = room.seats[side];

    // 同一位玩家在别处恢复：让旧连接失效，避免双开
    const oldWs = seat.ws;
    if (oldWs && oldWs !== ws) {
      oldWs.meta = null;
      send(oldWs, { type: 'session_replaced', message: '该座位已在其他页面恢复' });
      try { oldWs.close(4001, 'session replaced'); } catch (err) { /* 忽略 */ }
    }

    attachSocket(room, seat, side, ws);
    room.lastActivity = now();

    send(ws, Object.assign({
      type: 'room_joined',
      token: seat.token,
      side: side,
      resumed: true
    }, makeSnapshot(room)));

    // 通知另一方：对手已重新上线
    const otherSeat = room.seats[E.otherPlayer(side)];
    if (otherSeat && otherSeat.ws) {
      broadcastRoomUpdate(room);
    }
  }

  function handleRematch(ws, msg) {
    const meta = ws.meta;
    if (!meta) {
      sendError(ws, 'NOT_IN_ROOM', '你不在房间中', 'rematch');
      return;
    }
    const room = rooms.get(meta.roomCode);
    if (!room) {
      ws.meta = null;
      sendError(ws, 'ROOM_NOT_FOUND', '房间已解散', 'rematch');
      return;
    }
    const seat = room.seats[meta.side];
    if (!seat || seat.ws !== ws) {
      sendError(ws, 'STALE_CONNECTION', '连接已失效，请刷新页面', 'rematch');
      return;
    }
    if (room.phase !== 'finished' || !room.outcome) {
      sendError(ws, 'GAME_NOT_FINISHED', '当前对局还没有结束', 'rematch');
      return;
    }
    if (!room.seats.red || !room.seats.blue) {
      sendError(ws, 'NO_OPPONENT', '对方已离开，无法再来一局', 'rematch');
      return;
    }
    const agree = msg.agree !== false;
    room.rematchVotes[meta.side] = agree;
    room.lastActivity = now();

    if (room.rematchVotes.red && room.rematchVotes.blue) {
      // 双方都同意：开新局，重新随机分布
      startNewGame(room);
      broadcastGameState(room, null);
    } else {
      broadcastRoomUpdate(room);
    }
  }

  function handleAction(ws, msg) {
    const type = msg.type;
    const meta = ws.meta;
    if (!meta) {
      sendError(ws, 'NOT_IN_ROOM', '你不在任何房间中', type);
      return;
    }
    const room = rooms.get(meta.roomCode);
    if (!room) {
      ws.meta = null;
      sendError(ws, 'ROOM_NOT_FOUND', '房间已解散', type);
      return;
    }
    const seat = room.seats[meta.side];
    if (!seat || seat.ws !== ws) {
      sendError(ws, 'STALE_CONNECTION', '连接已失效，请刷新页面', type);
      return;
    }
    if (room.phase !== 'playing' || room.game.status !== 'playing') {
      sendError(ws, 'GAME_NOT_PLAYING', '对局尚未开始或已经结束', type);
      return;
    }
    if (room.game.turn !== meta.side) {
      sendError(ws, 'NOT_YOUR_TURN', '还没轮到你行动', type);
      return;
    }

    let result;
    if (type === 'reveal') {
      if (!Number.isInteger(msg.index)) {
        sendError(ws, 'INVALID_ACTION', '请选择要翻开的格子', type);
        return;
      }
      result = E.revealPiece(room.game, msg.index);
    } else if (type === 'move') {
      if (!Number.isInteger(msg.from) || !Number.isInteger(msg.to)) {
        sendError(ws, 'INVALID_ACTION', '请选择要移动的棋子和目标格', type);
        return;
      }
      result = E.movePiece(room.game, msg.from, msg.to);
    } else if (type === 'surrender') {
      result = E.surrender(room.game, meta.side);
    } else {
      sendError(ws, 'UNKNOWN_MESSAGE', '未知的操作类型', type);
      return;
    }

    if (!result.ok) {
      sendError(ws, result.code || 'ILLEGAL_ACTION', result.error || '这一步走不通', type);
      return;
    }

    room.game = result.state;
    room.lastActivity = now();
    const action = serializeAction(result.action, result.state.ply);
    room.history.push(action);
    if (action.type === 'surrender') {
      // 认输动作本身不改变棋盘，历史中只记录最终手数
      action.winner = result.state.winner;
    }
    if (result.outcome) {
      room.outcome = result.outcome;
      room.phase = 'finished';
      room.rematchVotes = { red: false, blue: false };
    }
    broadcastGameState(room, action);
  }

  function handleMessage(ws, raw) {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (err) {
      sendError(ws, 'BAD_MESSAGE', '消息格式不正确', 'parse');
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') {
      sendError(ws, 'BAD_MESSAGE', '消息格式不正确', 'parse');
      return;
    }

    switch (msg.type) {
      case 'ping':
        send(ws, { type: 'pong', t: now() });
        break;
      case 'create_room':
        handleCreateRoom(ws);
        break;
      case 'join_room':
        handleJoinRoom(ws, msg);
        break;
      case 'resume_room':
        handleResumeRoom(ws, msg);
        break;
      case 'leave_room':
        leaveCurrentRoom(ws);
        break;
      case 'rematch':
        handleRematch(ws, msg);
        break;
      case 'reveal':
      case 'move':
      case 'surrender':
        handleAction(ws, msg);
        break;
      default:
        sendError(ws, 'UNKNOWN_MESSAGE', '未知的消息类型', null);
    }
  }

  /* ---------------------- WebSocket 连接与定时任务 ---------------------- */

  wss.on('connection', function (ws) {
    ws.isAlive = true;
    ws.meta = null;

    ws.on('pong', function () { ws.isAlive = true; });
    ws.on('message', function (raw) {
      try {
        handleMessage(ws, raw);
      } catch (err) {
        console.error('[ws] 处理消息出错：', err);
        sendError(ws, 'SERVER_ERROR', '服务器开小差了，请稍后重试', null);
      }
    });
    ws.on('close', function () { handleSocketClose(ws); });
    ws.on('error', function () { /* close 事件会处理清理 */ });
  });

  const heartbeatTimer = setInterval(function () {
    wss.clients.forEach(function (ws) {
      if (ws.isAlive === false) {
        try { ws.terminate(); } catch (err) { /* 忽略 */ }
        return;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch (err) { /* 忽略 */ }
    });
  }, cfg.heartbeatMs);
  if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();

  const sweepTimer = setInterval(function () {
    const cutoff = now() - cfg.roomTtlMs;
    rooms.forEach(function (room) {
      if (room.lastActivity > cutoff) return;
      ['red', 'blue'].forEach(function (side) {
        const seat = room.seats[side];
        if (seat && seat.ws) {
          send(seat.ws, { type: 'room_closed', code: room.code, reason: 'expired', message: '房间长时间无操作，已自动关闭', final: null });
        }
      });
      cleanupRoom(room);
    });
  }, Math.min(60000, Math.max(1000, Math.floor(cfg.roomTtlMs / 2))));
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

  api.listen = function (port, host) {
    return new Promise(function (resolve, reject) {
      function onError(err) {
        httpServer.removeListener('listening', onListening);
        reject(err);
      }
      function onListening() {
        httpServer.removeListener('error', onError);
        resolve(httpServer.address());
      }
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(port === undefined ? cfg.port : port, host === undefined ? cfg.host : host);
    });
  };

  api.close = function () {
    clearInterval(heartbeatTimer);
    clearInterval(sweepTimer);
    rooms.forEach(function (room) {
      cleanupRoom(room);
    });
    wss.clients.forEach(function (ws) {
      try { ws.terminate(); } catch (err) { /* 忽略 */ }
    });
    return new Promise(function (resolve) {
      wss.close(function () {
        httpServer.close(function () { resolve(); });
        if (typeof httpServer.closeAllConnections === 'function') httpServer.closeAllConnections();
      });
    });
  };

  return api;
}

/* --------------------------------------------------------------------------
 * 启动入口
 * ------------------------------------------------------------------------ */

function getLanAddresses() {
  const list = [];
  const interfaces = os.networkInterfaces();
  Object.keys(interfaces).forEach(function (name) {
    (interfaces[name] || []).forEach(function (item) {
      if (item.family === 'IPv4' && !item.internal) list.push(item.address);
    });
  });
  return list;
}

async function main() {
  const gameServer = createGameServer();
  const cfg = {
    host: process.env.HOST || DEFAULTS.host,
    port: Number(process.env.PORT) || DEFAULTS.port
  };
  let address;
  try {
    address = await gameServer.listen(cfg.port, cfg.host);
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      console.error('端口 ' + cfg.port + ' 已被占用，请设置 PORT 环境变量后重试，例如：PORT=4180 npm start');
    } else {
      console.error('服务器启动失败：', err && err.message ? err.message : err);
    }
    process.exitCode = 1;
    return;
  }
  const port = address.port;
  console.log('草丛斗兽棋已启动：');
  console.log('  本机访问：http://127.0.0.1:' + port);
  if (cfg.host === '0.0.0.0' || cfg.host === '::') {
    getLanAddresses().forEach(function (ip) {
      console.log('  局域网访问：http://' + ip + ':' + port);
    });
    console.log('  远程好友：把上面的地址（或通过内网穿透 / 反向代理映射后的地址）发给对方即可联机。');
  } else {
    console.log('  当前监听地址：' + cfg.host + '（如需局域网联机请使用 HOST=0.0.0.0）');
  }
  const reconnectSeconds = Math.round((Number(process.env.RECONNECT_GRACE_MS) || DEFAULTS.reconnectGraceMs) / 1000);
  console.log('  在线对战：创建房间后分享房间码或邀请链接；掉线后有 ' + reconnectSeconds + ' 秒重连时间。');

  const shutdown = function () {
    gameServer.close().then(function () { process.exit(0); });
    setTimeout(function () { process.exit(0); }, 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  main();
}

module.exports = {
  createGameServer: createGameServer,
  publicState: publicState,
  serializeAction: serializeAction
};
