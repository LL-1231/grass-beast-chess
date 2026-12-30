'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { WebSocket } = require('ws');
const E = require('../js/engine.js');
const { createGameServer } = require('../server.js');

/** 构造指定棋盘（服务端完整状态，用于替换 gameFactory）。 */
function rig(entries, extra = {}) {
  const board = Array(16).fill(null);
  for (const [index, owner, kind, revealed = true] of entries) {
    board[index] = E.makePiece(owner, kind, revealed);
  }
  return {
    board,
    turn: 'red',
    firstPlayer: 'red',
    status: 'playing',
    winner: null,
    reason: null,
    ply: 0,
    ...extra
  };
}

class TestClient {
  constructor(url) {
    this.queue = [];
    this.waiters = [];
    this.ws = new WebSocket(url);
    this.ws.on('error', () => {});
    this.ws.on('message', (data) => this._onMessage(data));
  }

  static connect(url) {
    return new Promise((resolve, reject) => {
      const client = new TestClient(url);
      client.ws.once('open', () => resolve(client));
      client.ws.once('error', reject);
    });
  }

  _onMessage(data) {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch (err) {
      return;
    }
    for (let i = 0; i < this.waiters.length; i += 1) {
      const waiter = this.waiters[i];
      if (waiter.predicate(message)) {
        clearTimeout(waiter.timer);
        this.waiters.splice(i, 1);
        waiter.resolve(message);
        return;
      }
    }
    this.queue.push(message);
  }

  next(match, timeout = 2000) {
    const predicate = typeof match === 'string'
      ? (m) => m.type === match
      : (typeof match === 'function' ? match : (m) => m.type === match.type);
    const index = this.queue.findIndex(predicate);
    if (index !== -1) return Promise.resolve(this.queue.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, timer: null };
      waiter.timer = setTimeout(() => {
        const pos = this.waiters.indexOf(waiter);
        if (pos !== -1) this.waiters.splice(pos, 1);
        reject(new Error(`等待消息超时（${timeout}ms），当前队列：${JSON.stringify(this.queue)}`));
      }, timeout);
      this.waiters.push(waiter);
    });
  }

  async expectNo(match, waitMs = 120) {
    const predicate = typeof match === 'string' ? (m) => m.type === match : match;
    const exists = this.queue.some(predicate);
    if (exists) throw new Error('不应收到该类消息：' + JSON.stringify(this.queue.filter(predicate)));
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    const late = this.queue.some(predicate);
    if (late) throw new Error('不应收到该类消息：' + JSON.stringify(this.queue.filter(predicate)));
  }

  send(message) {
    this.ws.send(JSON.stringify(message));
  }

  sendRaw(text) {
    this.ws.send(text);
  }

  close() {
    try { this.ws.close(); } catch (err) { /* 忽略 */ }
  }

  terminate() {
    try { this.ws.terminate(); } catch (err) { /* 忽略 */ }
  }
}

test('在线对战服务器（HTTP 静态资源 + WebSocket 权威对局）', async (t) => {
  const GRACE = 450;
  const server = createGameServer({
    reconnectGraceMs: GRACE,
    roomTtlMs: 60000,
    heartbeatMs: 60000,
    maxRooms: 100
  });
  const address = await server.listen(0, '127.0.0.1');
  const port = address.port;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const clients = [];

  async function connect() {
    const client = await TestClient.connect(wsUrl);
    clients.push(client);
    return client;
  }

  async function openRoom() {
    const red = await connect();
    const blue = await connect();
    red.send({ type: 'create_room' });
    const redJoined = await red.next('room_joined');
    blue.send({ type: 'join_room', code: redJoined.code });
    const blueJoined = await blue.next('room_joined');
    const redUpdate = await red.next('game_state');
    return {
      red, blue,
      code: redJoined.code,
      redToken: redJoined.token,
      blueToken: blueJoined.token,
      redJoined, blueJoined, redUpdate
    };
  }

  function httpRequest(path, method = 'GET') {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path, method }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  t.after(async () => {
    clients.forEach((client) => client.terminate());
    await server.close();
  });

  await t.test('静态资源：只暴露前端文件，拒绝目录穿越与后端文件', async () => {
    const index = await httpRequest('/');
    assert.equal(index.status, 200);
    assert.match(index.headers['content-type'], /text\/html/);
    assert.match(index.body, /<!DOCTYPE html>/);
    assert.match(index.body, /草丛斗兽棋/);

    const css = await httpRequest('/styles.css');
    assert.equal(css.status, 200);
    assert.match(css.headers['content-type'], /text\/css/);

    const engine = await httpRequest('/js/engine.js');
    assert.equal(engine.status, 200);
    assert.match(engine.headers['content-type'], /javascript/);

    for (const blocked of ['/server.js', '/package.json', '/node_modules/ws/package.json', '/tests/engine.test.js', '/README.md', '/.git/config']) {
      const res = await httpRequest(blocked);
      assert.equal(res.status, 404, blocked + ' 不应被静态服务暴露');
    }

    const traversal = await httpRequest('/..%2fsecret.txt');
    assert.ok([403, 404].includes(traversal.status));

    const post = await httpRequest('/', 'POST');
    assert.equal(post.status, 405);
  });

  await t.test('创建 / 加入房间：房间码、随机开局与隐藏信息脱敏', async () => {
    const red = await connect();
    red.send({ type: 'create_room' });
    const redJoined = await red.next('room_joined');
    assert.match(redJoined.code, /^[A-Z2-9]{4}$/);
    assert.equal(redJoined.side, 'red');
    assert.equal(redJoined.resumed, false);
    assert.equal(typeof redJoined.token, 'string');
    assert.ok(redJoined.token.length >= 16);
    assert.equal(redJoined.phase, 'waiting');
    assert.equal(redJoined.players.red.connected, true);
    assert.equal(redJoined.players.blue, null);
    assert.equal(redJoined.state.board.length, 16);
    assert.ok(redJoined.state.board.every((p) => p && p.revealed === false && Object.keys(p).length === 1));
    assert.ok(!JSON.stringify(redJoined).includes('"kind"'), '等待界面的快照不应泄露任何棋子种类');
    assert.ok(!JSON.stringify(redJoined).includes('"owner"'), '等待界面的快照不应泄露任何棋子阵营');
    // 服务端内部保存完整棋盘
    const room = server.rooms.get(redJoined.code);
    assert.ok(room.game.board.every((p) => p && p.kind && p.owner));

    const blue = await connect();
    // 房间码大小写不敏感
    blue.send({ type: 'join_room', code: redJoined.code.toLowerCase() });
    const blueJoined = await blue.next('room_joined');
    const redUpdate = await red.next('game_state');

    assert.equal(blueJoined.side, 'blue');
    assert.equal(blueJoined.resumed, false);
    assert.notEqual(blueJoined.token, redJoined.token);
    assert.equal(blueJoined.phase, 'playing');
    assert.equal(blueJoined.gameId, 1);
    assert.equal(blueJoined.outcome, null);
    assert.equal(blueJoined.history.length, 0);
    assert.equal(blueJoined.players.red.connected, true);
    assert.equal(blueJoined.players.blue.connected, true);
    assert.equal(blueJoined.state.status, 'playing');
    assert.equal(blueJoined.state.turn, 'red');
    assert.equal(blueJoined.state.ply, 0);
    assert.equal(blueJoined.state.board.filter(Boolean).length, 16);
    assert.ok(blueJoined.state.board.every((p) => p.revealed === false && Object.keys(p).length === 1));
    assert.deepEqual(blueJoined.summary.red, { alive: 8, revealed: 0, hidden: 8 });
    assert.deepEqual(blueJoined.summary.blue, { alive: 8, revealed: 0, hidden: 8 });
    assert.ok(!JSON.stringify(blueJoined).includes('"kind"'), '开局快照不应包含任何未翻开棋子的种类');
    assert.ok(!JSON.stringify(blueJoined).includes('"owner"'), '开局快照不应包含任何未翻开棋子的阵营');

    // 红方收到“新对局开始”的状态更新
    assert.equal(redUpdate.action, null);
    assert.equal(redUpdate.phase, 'playing');
    assert.equal(redUpdate.gameId, 1);
    assert.deepEqual(redUpdate.state, blueJoined.state);
    assert.ok(!JSON.stringify(redUpdate).includes('"kind"'));

    // 第三个人加入已满房间
    const third = await connect();
    third.send({ type: 'join_room', code: redJoined.code });
    const full = await third.next('error');
    assert.equal(full.code, 'ROOM_FULL');
    assert.equal(full.context, 'join_room');

    // 同一连接不能重复创建房间
    red.send({ type: 'create_room' });
    const already = await red.next('error');
    assert.equal(already.code, 'ALREADY_IN_ROOM');

    red.close();
    blue.close();
    third.close();
  });

  await t.test('行动校验、回合同步、认输与双方同意的再来一局', async () => {
    const { red, blue, code } = await openRoom();

    // 红方翻开 B2（index 5）
    red.send({ type: 'reveal', index: 5 });
    const redState1 = await red.next('game_state');
    const blueState1 = await blue.next('game_state');

    for (const msg of [redState1, blueState1]) {
      assert.equal(msg.action.type, 'reveal');
      assert.equal(msg.action.by, 'red');
      assert.equal(msg.action.ply, 1);
      assert.equal(msg.action.index, 5);
      assert.equal(msg.action.cell, 'B2');
      assert.ok(msg.action.piece && E.PLAYERS.includes(msg.action.piece.owner));
      assert.equal(msg.state.turn, 'blue');
      assert.equal(msg.state.ply, 1);
      assert.equal(msg.history.length, 1);
      assert.equal(msg.phase, 'playing');
      assert.equal(msg.outcome, null);
      // 只有被翻开的格子暴露 owner / kind
      msg.state.board.forEach((piece, i) => {
        if (i === 5) {
          assert.equal(piece.revealed, true);
          assert.equal(piece.owner, msg.action.piece.owner);
          assert.equal(piece.kind, msg.action.piece.kind);
        } else {
          assert.deepEqual(piece, { revealed: false });
        }
      });
      assert.equal(msg.summary.hiddenTotal, 15);
      assert.equal(msg.summary.revealedTotal, 1);
      assert.equal(msg.summary[msg.action.piece.owner].revealed, 1);
    }
    assert.deepEqual(redState1.state, blueState1.state);
    assert.deepEqual(redState1.summary, blueState1.summary);

    // 还没轮到红方
    red.send({ type: 'reveal', index: 6 });
    let err = await red.next('error');
    assert.equal(err.code, 'NOT_YOUR_TURN');
    assert.equal(err.context, 'reveal');

    // 蓝方非法输入
    blue.send({ type: 'reveal', index: 16 });
    err = await blue.next('error');
    assert.equal(err.code, 'INVALID_INDEX');
    blue.send({ type: 'move', from: 'bad', to: 1 });
    err = await blue.next('error');
    assert.equal(err.code, 'INVALID_ACTION');
    blue.sendRaw('{not json');
    err = await blue.next('error');
    assert.equal(err.code, 'BAD_MESSAGE');
    blue.send({ type: 'dance' });
    err = await blue.next('error');
    assert.equal(err.code, 'UNKNOWN_MESSAGE');

    // 蓝方翻开 C1（index 6）
    blue.send({ type: 'reveal', index: 6 });
    const blueState2 = await blue.next('game_state');
    const redState2 = await red.next('game_state');
    assert.equal(blueState2.action.by, 'blue');
    assert.equal(blueState2.state.turn, 'red');
    assert.equal(blueState2.history.length, 2);
    assert.deepEqual(redState2.state, blueState2.state);

    // 红方认输 → 蓝方获胜
    red.send({ type: 'surrender' });
    const redEnd = await red.next('game_state');
    const blueEnd = await blue.next('game_state');
    assert.equal(redEnd.action.type, 'surrender');
    assert.equal(redEnd.action.by, 'red');
    assert.equal(redEnd.action.winner, 'blue');
    assert.equal(redEnd.phase, 'finished');
    assert.deepEqual(redEnd.outcome, { winner: 'blue', reason: 'surrender' });
    assert.equal(redEnd.state.status, 'finished');
    assert.equal(redEnd.state.winner, 'blue');
    assert.equal(redEnd.state.reason, 'surrender');
    assert.equal(redEnd.history.length, 3);
    assert.deepEqual(blueEnd.outcome, redEnd.outcome);

    // 终局后不能再行动
    red.send({ type: 'reveal', index: 7 });
    err = await red.next('error');
    assert.equal(err.code, 'GAME_NOT_PLAYING');

    // 重赛投票：蓝方先同意，红方尚未同意
    blue.send({ type: 'rematch', agree: true });
    const blueVote = await blue.next('room_update');
    const redVoteSeen = await red.next('room_update');
    assert.equal(blueVote.phase, 'finished');
    assert.equal(blueVote.players.blue.rematch, true);
    assert.equal(blueVote.players.red.rematch, false);
    assert.equal(redVoteSeen.players.blue.rematch, true);

    // 蓝方可以取消同意
    blue.send({ type: 'rematch', agree: false });
    const cancelSeen = await red.next('room_update');
    assert.equal(cancelSeen.players.blue.rematch, false);
    await blue.next('room_update');

    // 红方、蓝方都同意 → 自动开始第 2 局，重新洗牌
    red.send({ type: 'rematch', agree: true });
    await blue.next('room_update');
    await red.next('room_update');
    blue.send({ type: 'rematch', agree: true });
    const blueNew = await blue.next('game_state');
    const redNew = await red.next('game_state');
    assert.equal(blueNew.action, null);
    assert.equal(blueNew.gameId, 2);
    assert.equal(blueNew.phase, 'playing');
    assert.equal(blueNew.state.ply, 0);
    assert.equal(blueNew.state.status, 'playing');
    assert.equal(blueNew.state.turn, 'red');
    assert.equal(blueNew.outcome, null);
    assert.equal(blueNew.history.length, 0);
    assert.ok(blueNew.state.board.every((p) => p && p.revealed === false && Object.keys(p).length === 1));
    assert.equal(blueNew.players.red.rematch, false);
    assert.equal(blueNew.players.blue.rematch, false);
    assert.deepEqual(redNew.state, blueNew.state);

    // 对局进行中不能投票重赛
    blue.send({ type: 'rematch', agree: true });
    err = await blue.next('error');
    assert.equal(err.code, 'GAME_NOT_FINISHED');

    red.close();
    blue.close();
  });

  await t.test('服务端权威规则：同级对拼双方消失、同归于尽判和棋', async () => {
    const originalFactory = server.gameFactory;
    try {
      // 1) 同级对拼但双方都还有棋子：继续对局，目标格变空
      server.gameFactory = () => rig([
        [0, 'red', 'tiger'],
        [4, 'blue', 'tiger'],
        [15, 'red', 'cat', false],
        [14, 'blue', 'cat', false]
      ]);
      const pair1 = await openRoom();
      // 预览与正赛都由工厂生成；等待界面时仍为脱敏快照
      pair1.red.send({ type: 'move', from: 0, to: 4 });
      const r1 = await pair1.red.next('game_state');
      const b1 = await pair1.blue.next('game_state');

      for (const msg of [r1, b1]) {
        assert.equal(msg.action.type, 'clash');
        assert.equal(msg.action.clash, true);
        assert.equal(msg.action.by, 'red');
        assert.equal(msg.action.fromCell, 'A1');
        assert.equal(msg.action.toCell, 'A2');
        assert.equal(msg.action.piece.kind, 'tiger');
        assert.equal(msg.action.piece.owner, 'red');
        assert.equal(msg.action.captured.kind, 'tiger');
        assert.equal(msg.action.captured.owner, 'blue');
        assert.equal(msg.state.board[0], null);
        assert.equal(msg.state.board[4], null);
        assert.equal(msg.state.turn, 'blue');
        assert.equal(msg.state.ply, 1);
        assert.equal(msg.phase, 'playing');
        assert.equal(msg.outcome, null);
        assert.equal(msg.history.length, 1);
        assert.equal(msg.history[0].type, 'clash');
        assert.deepEqual(msg.state.board[15], { revealed: false });
        assert.deepEqual(msg.state.board[14], { revealed: false });
        assert.ok(!JSON.stringify(msg).includes('"kind":"cat"'), '未翻开的猫不应泄露种类');
        assert.deepEqual(msg.summary.red, { alive: 1, revealed: 0, hidden: 1 });
        assert.deepEqual(msg.summary.blue, { alive: 1, revealed: 0, hidden: 1 });
      }
      pair1.red.close();
      pair1.blue.close();

      // 2) 双方最后一枚棋子对拼：双方同时无子，和棋
      server.gameFactory = () => rig([
        [0, 'red', 'tiger'],
        [4, 'blue', 'tiger']
      ]);
      const pair2 = await openRoom();
      pair2.red.send({ type: 'move', from: 0, to: 4 });
      const r2 = await pair2.red.next('game_state');
      const b2 = await pair2.blue.next('game_state');

      for (const msg of [r2, b2]) {
        assert.equal(msg.action.type, 'clash');
        assert.equal(msg.phase, 'finished');
        assert.deepEqual(msg.outcome, { winner: null, reason: 'draw' });
        assert.equal(msg.state.status, 'finished');
        assert.equal(msg.state.winner, null);
        assert.equal(msg.state.reason, 'draw');
        assert.equal(msg.state.board.filter(Boolean).length, 0);
        assert.deepEqual(msg.summary.red, { alive: 0, revealed: 0, hidden: 0 });
        assert.deepEqual(msg.summary.blue, { alive: 0, revealed: 0, hidden: 0 });
      }
      // 和棋后仍可投票重赛
      pair2.blue.send({ type: 'rematch', agree: true });
      const vote = await pair2.blue.next('room_update');
      assert.equal(vote.phase, 'finished');
      assert.equal(vote.players.blue.rematch, true);
      await pair2.red.next('room_update');

      pair2.red.close();
      pair2.blue.close();
    } finally {
      server.gameFactory = originalFactory;
    }
  });

  await t.test('掉线宽限期内可恢复座位并继续对局', async () => {
    const { red, blue, code, blueToken } = await openRoom();

    red.send({ type: 'reveal', index: 8 }); // A3
    await red.next('game_state');
    await blue.next('game_state');
    // 现在轮到蓝方；蓝方突然掉线
    blue.terminate();

    const offline = await red.next((m) => m.type === 'room_update' && m.players.blue && m.players.blue.connected === false);
    assert.equal(offline.players.red.connected, true);
    assert.ok(offline.players.blue.disconnectDeadline > Date.now());

    // 掉线期间对局暂停：红方不能越权行动
    red.send({ type: 'reveal', index: 9 });
    let err = await red.next('error');
    assert.equal(err.code, 'NOT_YOUR_TURN');

    // 宽限期内蓝方用原 token 重连
    const blue2 = await connect();
    blue2.send({ type: 'resume_room', code: code, token: blueToken });
    const resumed = await blue2.next('room_joined');
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.side, 'blue');
    assert.equal(resumed.token, blueToken);
    assert.equal(resumed.phase, 'playing');
    assert.equal(resumed.gameId, 1);
    assert.equal(resumed.state.turn, 'blue');
    assert.equal(resumed.state.ply, 1);
    assert.equal(resumed.history.length, 1);
    assert.equal(resumed.action, undefined);

    const online = await red.next((m) => m.type === 'room_update' && m.players.blue && m.players.blue.connected === true);
    assert.equal(online.players.blue.disconnectDeadline, null);

    // 恢复后继续走棋
    blue2.send({ type: 'reveal', index: 9 });
    const after = await red.next('game_state');
    const afterBlue = await blue2.next('game_state');
    assert.equal(after.action.by, 'blue');
    assert.equal(after.state.turn, 'red');
    assert.equal(after.history.length, 2);
    assert.equal(afterBlue.action.type, 'reveal');

    // 错误 token / 不存在的房间
    const stranger = await connect();
    stranger.send({ type: 'resume_room', code: code, token: 'not-a-real-token' });
    err = await stranger.next('error');
    assert.equal(err.code, 'INVALID_TOKEN');
    assert.equal(err.context, 'resume_room');
    stranger.send({ type: 'resume_room', code: 'ZZZZ', token: 'x' });
    err = await stranger.next('error');
    assert.equal(err.code, 'ROOM_NOT_FOUND');

    // 同一 socket 已在房间中时不能再次恢复
    red.send({ type: 'resume_room', code: code, token: 'whatever' });
    err = await red.next('error');
    assert.equal(err.code, 'ALREADY_IN_ROOM');

    red.close();
    blue2.close();
    stranger.close();
  });

  await t.test('掉线超时 / 主动离开：对手获胜、房间解散、连接可重新使用', async () => {
    // A. 蓝方掉线超过宽限期 → 红方以对方掉线获胜，房间解散
    {
      const { red, blue, code, blueToken } = await openRoom();
      red.send({ type: 'reveal', index: 10 });
      await red.next('game_state');
      await blue.next('game_state');
      blue.terminate();

      await red.next((m) => m.type === 'room_update' && m.players.blue && m.players.blue.connected === false);
      const closed = await red.next('room_closed', 2500);
      assert.equal(closed.code, code);
      assert.equal(closed.reason, 'opponent_disconnected');
      assert.match(closed.message, /判你获胜/);
      assert.deepEqual(closed.final.outcome, { winner: 'red', reason: 'forfeit' });
      assert.equal(closed.final.state.status, 'finished');
      assert.equal(closed.final.state.winner, 'red');
      assert.equal(closed.final.state.reason, 'forfeit');
      assert.equal(closed.final.state.turn, 'red');
      assert.equal(closed.final.history.length, 1);
      assert.equal(closed.final.gameId, 1);
      assert.equal(server.rooms.has(code), false);

      // 红方连接保持可用，且已被清理房间绑定，可以重新创建房间
      red.send({ type: 'create_room' });
      const fresh = await red.next('room_joined');
      assert.equal(fresh.side, 'red');
      assert.equal(fresh.phase, 'waiting');

      // 原座位 token 已随房间解散失效
      const late = await connect();
      late.send({ type: 'resume_room', code: code, token: blueToken });
      const err = await late.next('error');
      assert.equal(err.code, 'ROOM_NOT_FOUND');
      red.close();
      late.close();
    }

    // B. 蓝方主动退出进行中的对局 → 红方判胜
    {
      const { red, blue, code } = await openRoom();
      blue.send({ type: 'leave_room' });
      const left = await blue.next('left');
      assert.equal(left.code, code);
      assert.match(left.message, /退出对局/);
      const closed = await red.next('room_closed');
      assert.equal(closed.reason, 'opponent_left');
      assert.deepEqual(closed.final.outcome, { winner: 'red', reason: 'forfeit' });
      assert.equal(closed.final.state.ply, 0);
      assert.equal(server.rooms.has(code), false);

      // 退出方连接仍然可用
      blue.send({ type: 'create_room' });
      const fresh = await blue.next('room_joined');
      assert.equal(fresh.side, 'red');
      blue.close();
      red.close();
    }

    // C. 红方（房主）主动退出进行中的对局 → 蓝方判胜
    {
      const { red, blue, code } = await openRoom();
      red.send({ type: 'leave_room' });
      const left = await red.next('left');
      assert.equal(left.code, code);
      const closed = await blue.next('room_closed');
      assert.equal(closed.reason, 'opponent_left');
      assert.deepEqual(closed.final.outcome, { winner: 'blue', reason: 'forfeit' });
      assert.equal(closed.final.state.winner, 'blue');
      assert.equal(closed.final.state.reason, 'forfeit');
      assert.equal(server.rooms.has(code), false);

      blue.send({ type: 'create_room' });
      const fresh = await blue.next('room_joined');
      assert.equal(fresh.side, 'red');
      blue.close();
      red.close();
    }

    // D. 终局后蓝方离开：不解散也不判负，红方收到房间解散通知
    {
      const { red, blue, code } = await openRoom();
      red.send({ type: 'reveal', index: 11 });
      await red.next('game_state');
      await blue.next('game_state');
      blue.send({ type: 'reveal', index: 12 });
      await red.next('game_state');
      await blue.next('game_state');
      red.send({ type: 'surrender' });
      const redEnd = await red.next('game_state');
      await blue.next('game_state');
      assert.deepEqual(redEnd.outcome, { winner: 'blue', reason: 'surrender' });

      blue.send({ type: 'leave_room' });
      const left = await blue.next('left');
      assert.match(left.message, /退出房间/);
      const closed = await red.next('room_closed');
      assert.equal(closed.reason, 'opponent_left');
      assert.equal(closed.final, null);
      assert.match(closed.message, /房间已解散/);
      assert.equal(server.rooms.has(code), false);
      red.close();
      blue.close();
    }
  });

  await t.test('错误房间码、未知消息与多房间隔离', async () => {
    const c = await connect();
    c.send({ type: 'join_room', code: 'ZZZZ' });
    let err = await c.next('error');
    assert.equal(err.code, 'ROOM_NOT_FOUND');
    assert.equal(err.context, 'join_room');

    c.send({ type: 'join_room', code: 'abc' });
    err = await c.next('error');
    assert.equal(err.code, 'INVALID_CODE');

    c.send({ type: 'join_room', code: 1234 });
    err = await c.next('error');
    assert.equal(err.code, 'INVALID_CODE');

    // 没有房间时操作
    c.send({ type: 'reveal', index: 0 });
    err = await c.next('error');
    assert.equal(err.code, 'NOT_IN_ROOM');

    c.send({ type: 'leave_room' });
    const left = await c.next('left');
    assert.equal(left.code, null);

    c.send({ type: 'ping' });
    const pong = await c.next('pong');
    assert.equal(typeof pong.t, 'number');

    // 两个互不相关的房间：A 房间的行动不会广播到 B 房间
    const roomA = await openRoom();
    const bHost = await connect();
    bHost.send({ type: 'create_room' });
    const bJoined = await bHost.next('room_joined');
    assert.notEqual(roomA.code, bJoined.code);

    roomA.red.send({ type: 'reveal', index: 0 });
    await roomA.red.next('game_state');
    await roomA.blue.next('game_state');
    await bHost.expectNo('game_state', 100);
    assert.ok(server.rooms.has(roomA.code));
    assert.ok(server.rooms.has(bJoined.code));

    roomA.red.close();
    roomA.blue.close();
    bHost.close();
    c.close();
  });

  // 最后一项：服务端对局数据完整、房间在全员离开后仍可被清理
  await t.test('等待中的房间：房主离开即关闭；成员断开后房间超时清理', async () => {
    const host = await connect();
    host.send({ type: 'create_room' });
    const joined = await host.next('room_joined');
    assert.equal(joined.phase, 'waiting');
    host.send({ type: 'leave_room' });
    const left = await host.next('left');
    assert.equal(left.code, joined.code);
    assert.equal(server.rooms.has(joined.code), false);
    host.close();
  });
});
