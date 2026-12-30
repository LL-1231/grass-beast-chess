/*
 * 草丛斗兽棋 · 界面与交互（桃源暗棋主题）
 * ------------------------------------------------------------
 * - 规则由 js/engine.js 负责（同屏模式本地结算；在线模式由服务器权威结算）
 * - 在线模式通过 /ws WebSocket 与服务端通信，客户端只保存服务器下发的公开状态
 * - 支持：大厅 / 创建房间 / 加入房间 / 邀请链接 / 断线重连 / 双方同意再来一局
 */
(function () {
  'use strict';

  var E = window.BeastChess;
  if (!E) {
    throw new Error('规则引擎加载失败：请确认 js/engine.js 已正确引入');
  }

  var PLAYER_INFO = {
    red: { name: '红方', seal: '红', other: 'blue' },
    blue: { name: '蓝方', seal: '蓝', other: 'red' }
  };

  var STORAGE_KEYS = {
    sound: 'grass-beast-chess:sound',
    score: 'grass-beast-chess:score:v1',
    session: 'grass-beast-chess:session'
  };

  var REASON_SHORT = {
    wiped: '全灭对手',
    surrender: '对方认输',
    stalemate: '对方无棋可走',
    draw: '双方同归于尽',
    forfeit: '对方掉线或离开'
  };

  // 草丛的轻微姿态变化：只和格子坐标有关，与棋子信息完全无关。
  var GRASS_VARIANTS = [
    { rot: '-4deg', scale: '0.97', x: '-2%', sx: 1 },
    { rot: '3deg', scale: '1.02', x: '2%', sx: -1 },
    { rot: '-2deg', scale: '0.95', x: '3%', sx: -1 },
    { rot: '4deg', scale: '1', x: '-3%', sx: 1 },
    { rot: '1deg', scale: '1.03', x: '0%', sx: -1 },
    { rot: '-5deg', scale: '0.96', x: '2%', sx: 1 },
    { rot: '2deg', scale: '0.99', x: '-1%', sx: 1 }
  ];

  var CONFETTI_COLORS = {
    red: ['#f6cf78', '#ef8b67', '#d26445', '#9ed07a', '#7fc7b9', '#fff0c2'],
    blue: ['#f6cf78', '#7fc7b9', '#4f9c95', '#ef8b67', '#9ed07a', '#fff0c2'],
    draw: ['#f6cf78', '#a4d196', '#f7c9b9', '#8fcbc0', '#fff0c2', '#e7c981']
  };

  var $ = function (id) { return document.getElementById(id); };
  var dom = {
    app: $('app'),
    switchModeBtn: $('switchModeBtn'),
    restartBtn: $('restartBtn'),
    leaveRoomBtn: $('leaveRoomBtn'),
    leaveRoomLabel: $('leaveRoomLabel'),
    soundBtn: $('soundBtn'),
    soundIconUse: $('soundIconUse'),
    rulesBtn: $('rulesBtn'),

    lobbyView: $('lobbyView'),
    lobbyError: $('lobbyError'),
    lobbyOfflineNote: $('lobbyOfflineNote'),
    createRoomBtn: $('createRoomBtn'),
    joinRoomBtn: $('joinRoomBtn'),
    roomCodeInput: $('roomCodeInput'),
    startLocalBtn: $('startLocalBtn'),

    waitingView: $('waitingView'),
    waitingCode: $('waitingCode'),
    inviteLinkInput: $('inviteLinkInput'),
    copyCodeBtn: $('copyCodeBtn'),
    copyLinkBtn: $('copyLinkBtn'),
    cancelWaitingBtn: $('cancelWaitingBtn'),

    gameView: $('gameView'),
    cards: { red: $('card-red'), blue: $('card-blue') },
    pips: { red: $('pips-red'), blue: $('pips-blue') },
    counts: { red: $('count-red'), blue: $('count-blue') },
    states: { red: $('state-red'), blue: $('state-blue') },
    roles: { red: $('role-red'), blue: $('role-blue') },

    versusMode: $('versusMode'),
    sessionTally: $('sessionTally'),
    redWins: $('redWins'),
    blueWins: $('blueWins'),
    versusRoom: $('versusRoom'),
    versusRoomCode: $('versusRoomCode'),

    tableModeLabel: $('tableModeLabel'),
    matchLabel: $('matchLabel'),
    turnStep: $('turnStep'),
    tableRoomChip: $('tableRoomChip'),
    turnBanner: $('turnBanner'),
    turnSeal: $('turnSeal'),
    turnTitle: $('turnTitle'),
    turnHint: $('turnHint'),
    boardFrame: $('boardFrame'),
    board: $('board'),
    controls: $('controls'),
    controlsLegend: $('controlsLegend'),
    cancelSelectBtn: $('cancelSelectBtn'),
    surrenderBtn: $('surrenderBtn'),
    surrenderLabel: $('surrenderLabel'),
    againBtn: $('againBtn'),
    againLabel: $('againLabel'),

    rankChain: $('rankChain'),
    rulesChain: $('rulesChain'),
    logList: $('logList'),
    logCount: $('logCount'),

    rulesDialog: $('rulesDialog'),
    confirmDialog: $('confirmDialog'),
    confirmSeal: $('confirmSeal'),
    confirmTitle: $('confirmTitle'),
    confirmMessage: $('confirmMessage'),
    confirmOk: $('confirmOk'),
    confirmCancel: $('confirmCancel'),

    resultDialog: $('resultDialog'),
    resultCard: $('resultCard'),
    resultConfetti: $('resultConfetti'),
    resultSeal: $('resultSeal'),
    resultTitle: $('resultTitle'),
    resultReason: $('resultReason'),
    statWinner: $('statWinner'),
    statReason: $('statReason'),
    statPlies: $('statPlies'),
    resultNote: $('resultNote'),
    inspectBtn: $('inspectBtn'),
    playAgainBtn: $('playAgainBtn'),

    connOverlay: $('connOverlay'),
    connTitle: $('connTitle'),
    connSub: $('connSub'),
    connCancelBtn: $('connCancelBtn'),

    toast: $('toast'),
    toastIcon: $('toastIcon'),
    toastText: $('toastText')
  };

  var cellEls = [];
  var pipEls = { red: [], blue: [] };

  /* ------------------------------------------------------------------------
   * 全局状态
   * ---------------------------------------------------------------------- */

  var mode = 'lobby'; // 'lobby' | 'local' | 'online'
  var view = 'lobby'; // 'lobby' | 'waiting' | 'game'
  var state = null;   // 同屏：完整引擎状态；在线：服务器下发的公开状态

  var selectedIndex = null;
  var focusIndex = 0;
  var flipIndex = null;
  var flipTimer = null;
  var resultTimer = null;
  var toastTimer = null;
  var gameEpoch = 0;

  var matchNumber = 1;     // 同屏对局序号
  var scoreRecorded = false;
  var lastMarks = {};
  var logEntries = [];

  var sessionScore = loadScore();
  var soundEnabled = loadSound();
  var pendingConfirm = null;
  var resultDialogPending = false;
  var audioCtx = null;

  // 在线状态
  var onlineSupported = /^https?:$/.test(window.location.protocol) && typeof window.WebSocket === 'function';
  var online = createEmptyOnline();
  var socket = null;
  var socketConnecting = null;
  var reconnectTimer = null;
  var resumeTimer = null;
  var bootTimer = null;
  var lobbyBusy = false;
  var lastCountdownSecond = null;

  function createEmptyOnline() {
    return {
      session: null,        // { code, token }
      code: null,
      yourSide: null,
      token: null,
      gameId: 0,
      phase: null,
      players: { red: null, blue: null },
      summary: null,
      history: [],
      outcome: null,
      roomClosed: false,
      pending: false,
      socketReady: false,
      reconnecting: false,
      bootResuming: false,
      replaced: false,
      clockOffset: 0
    };
  }

  function resetRoomFields() {
    var ready = online.socketReady;
    online.session = null;
    online.code = null;
    online.yourSide = null;
    online.token = null;
    online.gameId = 0;
    online.phase = null;
    online.players = { red: null, blue: null };
    online.summary = null;
    online.history = [];
    online.outcome = null;
    online.roomClosed = false;
    online.pending = false;
    online.reconnecting = false;
    online.bootResuming = false;
    online.replaced = false;
    online.clockOffset = 0;
    online.socketReady = ready;
  }

  /* ------------------------------------------------------------------------
   * 基础工具
   * ---------------------------------------------------------------------- */

  function other(player) {
    return player === 'red' ? 'blue' : 'red';
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function prefersReducedMotion() {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function iconSvg(name) {
    return '<svg class="icon" aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';
  }

  function sideHtml(player) {
    return '<b class="side-name ' + player + '">' + PLAYER_INFO[player].name + '</b>';
  }

  function animalIconSvg(kind, className) {
    return '<svg class="' + (className || 'mini-animal') + '" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><use href="#animal-' + kind + '"></use></svg>';
  }

  function pieceChip(piece, withOwner) {
    var ownerPrefix = withOwner ? PLAYER_INFO[piece.owner].name + '·' : '';
    return '<span class="log-piece ' + piece.owner + '">' + animalIconSvg(piece.kind, 'mini-animal') + ownerPrefix + piece.name + '</span>';
  }

  function normalizeRoomInput(raw) {
    return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  }

  function isValidRoomCode(code) {
    return /^[A-Z0-9]{4}$/.test(code);
  }

  function mySeat() {
    if (mode !== 'online' || !online.yourSide || !online.players) return null;
    return online.players[online.yourSide] || null;
  }

  function opponentSeat() {
    if (mode !== 'online' || !online.yourSide || !online.players) return null;
    return online.players[other(online.yourSide)] || null;
  }

  function secondsLeft(seat) {
    if (!seat || !seat.disconnectDeadline) return 0;
    var nowServer = Date.now() + (online.clockOffset || 0);
    return Math.max(0, Math.ceil((seat.disconnectDeadline - nowServer) / 1000));
  }

  function currentSummary() {
    if (mode === 'online') return online.summary;
    return state ? E.getSummary(state) : null;
  }

  /* ------------------------------------------------------------------------
   * 本地存储
   * ---------------------------------------------------------------------- */

  function loadScore() {
    var fallback = { red: 0, blue: 0 };
    try {
      var raw = window.localStorage.getItem(STORAGE_KEYS.score);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return fallback;
      return {
        red: Number.isFinite(parsed.red) && parsed.red >= 0 ? Math.floor(parsed.red) : 0,
        blue: Number.isFinite(parsed.blue) && parsed.blue >= 0 ? Math.floor(parsed.blue) : 0
      };
    } catch (err) {
      return fallback;
    }
  }

  function saveScore() {
    try {
      window.localStorage.setItem(STORAGE_KEYS.score, JSON.stringify(sessionScore));
    } catch (err) { /* 忽略 */ }
  }

  function loadSound() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEYS.sound);
      if (raw === '0') return false;
      if (raw === '1') return true;
    } catch (err) { /* 忽略 */ }
    return true;
  }

  function saveSound() {
    try {
      window.localStorage.setItem(STORAGE_KEYS.sound, soundEnabled ? '1' : '0');
    } catch (err) { /* 忽略 */ }
  }

  function readSavedSession() {
    try {
      var raw = window.sessionStorage.getItem(STORAGE_KEYS.session);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.code !== 'string' || typeof parsed.token !== 'string') return null;
      if (!isValidRoomCode(parsed.code) || parsed.token.length < 8) return null;
      return { code: parsed.code, token: parsed.token };
    } catch (err) {
      return null;
    }
  }

  function saveSavedSession(code, token) {
    try {
      window.sessionStorage.setItem(STORAGE_KEYS.session, JSON.stringify({ code: code, token: token }));
    } catch (err) { /* 忽略 */ }
  }

  function clearSavedSession() {
    try {
      window.sessionStorage.removeItem(STORAGE_KEYS.session);
    } catch (err) { /* 忽略 */ }
  }

  function setUrlRoom(code) {
    if (!/^https?:$/.test(window.location.protocol) || !window.history || !window.history.replaceState) return;
    try {
      var url = new URL(window.location.href);
      if (code) url.searchParams.set('room', code);
      else url.searchParams.delete('room');
      var next = url.pathname + (url.search ? url.search : '') + (url.hash || '');
      window.history.replaceState(null, '', next);
    } catch (err) { /* 忽略 */ }
  }

  /* ------------------------------------------------------------------------
   * 初始化静态结构
   * ---------------------------------------------------------------------- */

  function buildBoard() {
    var fragment = document.createDocumentFragment();
    cellEls = [];
    for (var i = 0; i < E.CELL_COUNT; i += 1) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cell';
      btn.dataset.index = String(i);
      btn.dataset.cell = E.cellName(i);
      btn.setAttribute('role', 'gridcell');
      btn.setAttribute('aria-rowindex', String(E.rowOf(i) + 1));
      btn.setAttribute('aria-colindex', String(E.colOf(i) + 1));
      btn.tabIndex = i === 0 ? 0 : -1;
      cellEls.push(btn);
      fragment.appendChild(btn);
    }
    dom.board.appendChild(fragment);
  }

  function buildPips() {
    ['red', 'blue'].forEach(function (player) {
      var html = '';
      for (var i = 0; i < 8; i += 1) html += '<i class="pip" aria-hidden="true"></i>';
      dom.pips[player].innerHTML = html;
      pipEls[player] = Array.prototype.slice.call(dom.pips[player].children);
    });
  }

  function buildRankChain(container) {
    if (!container) return;
    container.innerHTML = E.STRONGEST_FIRST.map(function (species) {
      return '<div class="rank-node"><span class="rank-bead" aria-hidden="true">' + animalIconSvg(species.kind, 'rank-animal') + '</span><span class="rank-name">' + species.name + '</span></div>';
    }).join('');
  }

  function updateCellSize() {
    if (!cellEls[0]) return;
    var width = cellEls[0].getBoundingClientRect().width;
    if (width > 0) dom.board.style.setProperty('--cell', width.toFixed(2) + 'px');
  }

  /* ------------------------------------------------------------------------
   * 视图与顶栏
   * ---------------------------------------------------------------------- */

  function showView(name) {
    var changed = view !== name;
    view = name;
    dom.lobbyView.hidden = name !== 'lobby';
    dom.waitingView.hidden = name !== 'waiting';
    dom.gameView.hidden = name !== 'game';
    document.body.dataset.view = name;
    if (changed) {
      try { window.scrollTo(0, 0); } catch (err) { /* 忽略 */ }
    }
    renderTopbar();
  }

  function renderTopbar() {
    var inLocal = mode === 'local' && view === 'game';
    var inOnlineRoom = mode === 'online' && (view === 'game' || view === 'waiting');
    dom.switchModeBtn.hidden = !inLocal || !onlineSupported;
    dom.restartBtn.hidden = !inLocal;
    dom.leaveRoomBtn.hidden = !inOnlineRoom;
    if (inOnlineRoom) {
      var label = view === 'waiting' ? '取消等待' : (online.roomClosed ? '返回大厅' : '退出房间');
      dom.leaveRoomLabel.textContent = label;
      dom.leaveRoomBtn.title = label;
      dom.leaveRoomBtn.setAttribute('aria-label', label);
    }
  }

  function showConnOverlay(title, sub, cancellable) {
    dom.connTitle.textContent = title || '请稍候';
    dom.connSub.textContent = sub || '';
    dom.connCancelBtn.hidden = !cancellable;
    dom.connOverlay.hidden = false;
  }

  function hideConnOverlay() {
    dom.connOverlay.hidden = true;
  }

  /* ------------------------------------------------------------------------
   * 同屏模式
   * ---------------------------------------------------------------------- */

  function startLocalGame(options) {
    var initial = Boolean(options && options.initial);
    gameEpoch += 1;
    if (flipTimer) { clearTimeout(flipTimer); flipTimer = null; }
    if (resultTimer) { clearTimeout(resultTimer); resultTimer = null; }
    resultDialogPending = false;
    closeOpenDialogs();
    mode = 'local';
    if (!initial) matchNumber += 1;
    state = E.createGame();
    selectedIndex = null;
    focusIndex = 0;
    flipIndex = null;
    lastMarks = {};
    scoreRecorded = false;
    logEntries = [];
    addLog({ type: 'start' });
    showView('game');
    renderAll();
    window.requestAnimationFrame(updateCellSize);
  }

  function enterLocalMode() {
    resetRoomFields();
    clearSavedSession();
    setUrlRoom(null);
    hideConnOverlay();
    clearLobbyError();
    setLobbyBusy(false);
    matchNumber = 1;
    startLocalGame({ initial: true });
  }

  function abandonToLobby() {
    gameEpoch += 1;
    clearFlip();
    if (resultTimer) { clearTimeout(resultTimer); resultTimer = null; }
    resultDialogPending = false;
    closeOpenDialogs();
    state = null;
    selectedIndex = null;
    flipIndex = null;
    lastMarks = {};
    logEntries = [];
    mode = 'lobby';
    lobbyBusy = false;
    setLobbyBusy(false);
    clearLobbyError();
    showView('lobby');
  }

  function recordLocalOutcome(outcome) {
    if (mode !== 'local' || scoreRecorded || !outcome) return;
    scoreRecorded = true;
    if (outcome.winner === 'red' || outcome.winner === 'blue') {
      sessionScore[outcome.winner] += 1;
      saveScore();
      renderSessionTally();
    }
  }

  function settleLocalOutcome(outcome, delay) {
    if (!outcome) return;
    recordLocalOutcome(outcome);
    addLog({ type: 'end', outcome: outcome });
    scheduleResultDialog(delay);
  }

  function doLocalReveal(index) {
    var result = E.revealPiece(state, index);
    if (!result.ok) {
      handleEngineError(result);
      return;
    }
    var reduced = prefersReducedMotion();
    clearFlip();
    state = result.state;
    selectedIndex = null;
    lastMarks = { reveal: index };
    flipIndex = reduced ? null : index;
    addLog({ type: 'reveal', action: result.action, ply: state.ply });
    if (result.outcome) settleLocalOutcome(result.outcome, reduced ? 140 : 820);
    renderAll();
    playSound('flip');
    if (flipIndex !== null) {
      var epoch = gameEpoch;
      flipTimer = setTimeout(function () {
        flipTimer = null;
        if (epoch === gameEpoch && flipIndex === index) {
          flipIndex = null;
          renderBoard();
        }
      }, 720);
    }
  }

  function doLocalMove(from, to) {
    var result = E.movePiece(state, from, to);
    if (!result.ok) {
      handleEngineError(result);
      return;
    }
    var reduced = prefersReducedMotion();
    var type = result.action.type;
    clearFlip();
    state = result.state;
    selectedIndex = null;
    lastMarks = { from: from, to: to };
    addLog({ type: type, action: result.action, ply: state.ply });
    if (result.outcome) {
      settleLocalOutcome(result.outcome, reduced ? 200 : (type === 'clash' ? 820 : 980));
    }
    renderAll();

    if (type === 'move') {
      animateMove(from, to);
      playSound('move');
    } else if (type === 'capture') {
      animateMove(from, to);
      showImpactBurstDelayed(to, result.action);
      playSound('capture');
    } else if (type === 'clash') {
      playClashAnimations(from, to, result.action);
      playSound('clash');
    }
  }

  function doLocalSurrender() {
    var result = E.surrender(state);
    if (!result.ok) {
      handleEngineError(result);
      return;
    }
    var reduced = prefersReducedMotion();
    clearFlip();
    state = result.state;
    selectedIndex = null;
    lastMarks = {};
    addLog({ type: 'surrender', action: result.action, ply: state.ply });
    settleLocalOutcome(result.outcome, reduced ? 160 : 360);
    renderAll();
  }

  function onRestartRequest() {
    if (mode !== 'local') return;
    if (!state || state.status !== 'playing' || state.ply === 0) {
      startLocalGame({ initial: false });
      return;
    }
    openConfirm({
      seal: '重',
      sealClass: 'seal-gold',
      title: '重新开始本局？',
      message: '当前棋盘进度将丢失，16 枚棋子会重新随机藏入草丛。',
      okText: '重新开局',
      okClass: 'btn-primary',
      cancelText: '继续对局',
      onConfirm: function () { startLocalGame({ initial: false }); }
    });
  }

  function onSwitchModeRequest() {
    if (mode !== 'local') return;
    if (state && state.status === 'playing' && state.ply > 0) {
      openConfirm({
        seal: '联',
        sealClass: 'seal-gold',
        title: '切换到在线对战？',
        message: '当前同屏对局进度将丢失，返回大厅后可以创建或加入在线房间。',
        okText: '返回大厅',
        okClass: 'btn-primary',
        cancelText: '继续下棋',
        onConfirm: function () { abandonToLobby(); }
      });
    } else {
      abandonToLobby();
    }
  }

  /* ------------------------------------------------------------------------
   * 在线模式：WebSocket 连接与重连
   * ---------------------------------------------------------------------- */

  function wsUrl() {
    return (window.location.protocol === 'https:' ? 'wss://' : 'ws://') + window.location.host + '/ws';
  }

  function connectSocket() {
    if (socket && socket.readyState === WebSocket.OPEN) {
      online.socketReady = true;
      return Promise.resolve(socket);
    }
    if (socketConnecting) return socketConnecting;

    socketConnecting = new Promise(function (resolve, reject) {
      var ws;
      try {
        ws = new WebSocket(wsUrl());
      } catch (err) {
        socketConnecting = null;
        reject(err);
        return;
      }
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        socketConnecting = null;
        try { ws.close(); } catch (err) { /* 忽略 */ }
        reject(new Error('连接超时'));
      }, 6000);

      ws.onopen = function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socketConnecting = null;
        socket = ws;
        online.socketReady = true;
        resolve(ws);
      };
      ws.onmessage = function (event) {
        handleSocketMessage(event.data);
      };
      ws.onclose = function () {
        if (socket === ws) {
          socket = null;
          online.socketReady = false;
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          socketConnecting = null;
          reject(new Error('无法连接服务器'));
          return;
        }
        handleSocketClosed(ws);
      };
      ws.onerror = function () { /* close 事件统一处理 */ };
    });
    return socketConnecting;
  }

  function sendSocket(message) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch (err) {
      return false;
    }
  }

  function stopConnTimers() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null; }
    if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
  }

  function handleSocketClosed(ws) {
    if (socket && ws !== socket) return;
    socket = null;
    online.socketReady = false;
    if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null; }

    if (online.replaced) return;

    if (online.bootResuming) {
      online.bootResuming = false;
      resetRoomFields();
      clearSavedSession();
      hideConnOverlay();
      mode = 'lobby';
      showView('lobby');
      showLobbyError('无法连接服务器，请确认已通过 npm start 启动');
      return;
    }

    if (online.session && (view === 'game' || view === 'waiting')) {
      if (!online.reconnecting) {
        online.reconnecting = true;
        online.pending = false;
        showConnOverlay('连接已断开', '正在重新连接服务器…', true);
        renderAll();
        scheduleReconnect(400);
      } else {
        scheduleReconnect(1400);
      }
    }
  }

  function scheduleReconnect(delay) {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null;
      if (!online.reconnecting || !online.session) return;
      connectSocket().then(function (ws) {
        if (!online.reconnecting || !online.session) return;
        if (resumeTimer) clearTimeout(resumeTimer);
        resumeTimer = setTimeout(function () {
          resumeTimer = null;
          if (online.reconnecting && socket === ws) {
            try { ws.close(); } catch (err) { /* 忽略 */ }
          }
        }, 3500);
        sendSocket({ type: 'resume_room', code: online.session.code, token: online.session.token });
      }).catch(function () {
        if (online.reconnecting) scheduleReconnect(1600);
      });
    }, delay);
  }

  function cancelReconnectAndReturn() {
    online.reconnecting = false;
    online.bootResuming = false;
    stopConnTimers();
    if (socket) {
      var old = socket;
      socket = null;
      online.socketReady = false;
      try { old.close(); } catch (err) { /* 忽略 */ }
    }
    goLobby('已返回大厅', 'info');
  }

  function bootResume(saved) {
    online.bootResuming = true;
    showConnOverlay('正在恢复对局…', '正在回到你的房间，请稍候', false);
    connectSocket().then(function () {
      if (!online.bootResuming) return;
      sendSocket({ type: 'resume_room', code: saved.code, token: saved.token });
      if (bootTimer) clearTimeout(bootTimer);
      bootTimer = setTimeout(function () {
        bootTimer = null;
        if (!online.bootResuming) return;
        online.bootResuming = false;
        if (socket) {
          var old = socket;
          socket = null;
          online.socketReady = false;
          try { old.close(); } catch (err) { /* 忽略 */ }
        }
        resetRoomFields();
        clearSavedSession();
        hideConnOverlay();
        mode = 'lobby';
        showView('lobby');
        showLobbyError('恢复对局超时，请重新加入房间');
      }, 4000);
    }).catch(function () {
      if (!online.bootResuming) return;
      online.bootResuming = false;
      hideConnOverlay();
      resetRoomFields();
      clearSavedSession();
      mode = 'lobby';
      showView('lobby');
      showLobbyError('无法连接服务器，请确认已通过 npm start 启动');
    });
  }

  /* ------------------------------------------------------------------------
   * 在线模式：消息处理
   * ---------------------------------------------------------------------- */

  function handleSocketMessage(raw) {
    var msg;
    try {
      msg = JSON.parse(raw);
    } catch (err) {
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'room_joined':
        handleRoomJoined(msg);
        break;
      case 'game_state':
        handleGameState(msg);
        break;
      case 'room_update':
        handleRoomUpdate(msg);
        break;
      case 'room_closed':
        handleRoomClosed(msg);
        break;
      case 'left':
        handleLeftRoom(msg);
        break;
      case 'session_replaced':
        handleSessionReplaced(msg);
        break;
      case 'error':
        handleServerError(msg);
        break;
      default:
        break;
    }
  }

  function handleRoomJoined(msg) {
    var prevView = view;
    var prevGameId = online.gameId;
    var wasReconnecting = online.reconnecting;
    var wasBoot = online.bootResuming;
    stopConnTimers();
    hideConnOverlay();
    setLobbyBusy(false);
    clearLobbyError();

    mode = 'online';
    online.bootResuming = false;
    online.reconnecting = false;
    online.replaced = false;
    online.session = { code: msg.code, token: msg.token };
    online.code = msg.code;
    online.yourSide = msg.side;
    online.token = msg.token;
    online.gameId = msg.gameId;
    online.phase = msg.phase;
    online.players = msg.players || { red: null, blue: null };
    online.summary = msg.summary || null;
    online.history = Array.isArray(msg.history) ? msg.history : [];
    online.outcome = msg.outcome || null;
    online.roomClosed = false;
    online.pending = false;
    online.clockOffset = (msg.serverTime || Date.now()) - Date.now();

    saveSavedSession(msg.code, msg.token);
    setUrlRoom(msg.code);

    clearFlip();
    if (resultTimer) { clearTimeout(resultTimer); resultTimer = null; }
    resultDialogPending = false;
    selectedIndex = null;
    flipIndex = null;
    lastMarks = {};
    focusIndex = 0;

    if (msg.phase === 'waiting') {
      state = msg.state || null;
      logEntries = [];
      showView('waiting');
      renderWaitingView();
      if (wasReconnecting || wasBoot) showToast('已回到房间，等待好友加入', 'info');
      return;
    }

    state = msg.state;
    rebuildLogFromHistory(online.history, online.outcome);
    var isNewGame = prevView !== 'game' || prevGameId !== online.gameId;
    if (isNewGame) closeResultDialogQuietly();
    showView('game');
    renderAll();
    if (msg.phase === 'finished') {
      scheduleResultDialog(320);
    }
    if (msg.resumed) {
      showToast((wasReconnecting || wasBoot) ? '已重新连接，回到对局' : '已回到房间', 'info');
    } else if (msg.side === 'blue' && msg.phase === 'playing') {
      showToast('已加入房间，对局开始', 'info');
    }
    window.requestAnimationFrame(updateCellSize);
  }

  function handleGameState(msg) {
    if (mode !== 'online') return;
    var prevView = view;
    var prevGameId = online.gameId;
    var incomingGameId = msg.gameId;
    var isNewGame = prevView !== 'game' || incomingGameId !== prevGameId;

    online.code = msg.code || online.code;
    online.phase = msg.phase;
    online.gameId = incomingGameId;
    online.players = msg.players || online.players;
    online.summary = msg.summary || null;
    online.history = Array.isArray(msg.history) ? msg.history : [];
    online.outcome = msg.outcome || null;
    online.clockOffset = (msg.serverTime || Date.now()) - Date.now();
    online.pending = false;
    online.roomClosed = false;
    online.socketReady = true;
    if (online.reconnecting) {
      online.reconnecting = false;
      stopConnTimers();
      hideConnOverlay();
    }
    lastCountdownSecond = null;
    state = msg.state;

    if (isNewGame) {
      gameEpoch += 1;
      clearFlip();
      if (resultTimer) { clearTimeout(resultTimer); resultTimer = null; }
      resultDialogPending = false;
      selectedIndex = null;
      flipIndex = null;
      lastMarks = {};
      focusIndex = 0;
      closeResultDialogQuietly();
      rebuildLogFromHistory(online.history, online.outcome);
      showView('game');
      renderAll();
      if (prevView === 'waiting') showToast('对手已加入，对局开始', 'info');
      else if (prevGameId && incomingGameId > prevGameId) showToast('新对局开始，' + (state.turn === online.yourSide ? '你先手' : '对方先手'), 'info');
      window.requestAnimationFrame(updateCellSize);
      return;
    }

    rebuildLogFromHistory(online.history, online.outcome);
    var action = msg.action || null;
    if (action) {
      applyOnlineLiveAction(action);
    } else {
      selectedIndex = null;
      renderAll();
      if (state.status === 'finished' && msg.outcome) scheduleResultDialog(300);
    }
    if (dom.resultDialog.open) refreshResultActions();
  }

  function applyOnlineLiveAction(action) {
    var reduced = prefersReducedMotion();
    clearFlip();
    selectedIndex = null;

    if (action.type === 'reveal') {
      flipIndex = reduced ? null : action.index;
      lastMarks = { reveal: action.index };
      renderAll();
      playSound('flip');
      if (flipIndex !== null) {
        var index = action.index;
        var epoch = gameEpoch;
        flipTimer = setTimeout(function () {
          flipTimer = null;
          if (epoch === gameEpoch && flipIndex === index) {
            flipIndex = null;
            renderBoard();
          }
        }, 720);
      }
    } else if (action.type === 'move' || action.type === 'capture' || action.type === 'clash') {
      lastMarks = { from: action.from, to: action.to };
      renderAll();
      if (action.type === 'move') {
        animateMove(action.from, action.to);
        playSound('move');
      } else if (action.type === 'capture') {
        animateMove(action.from, action.to);
        showImpactBurstDelayed(action.to, action);
        playSound('capture');
      } else {
        playClashAnimations(action.from, action.to, action);
        playSound('clash');
      }
    } else if (action.type === 'surrender') {
      lastMarks = {};
      renderAll();
    } else {
      renderAll();
    }

    if (state && state.status === 'finished') {
      var delay = reduced ? 160 : (action.type === 'reveal' ? 820 : (action.type === 'surrender' ? 360 : (action.type === 'clash' ? 820 : 980)));
      scheduleResultDialog(delay);
    }
  }

  function handleRoomUpdate(msg) {
    if (mode !== 'online') return;
    if (msg.code && online.code && msg.code !== online.code) return;
    var prevOpp = opponentSeat();
    var wasOppConnected = prevOpp ? prevOpp.connected !== false : false;
    online.players = msg.players || online.players;
    if (msg.phase) online.phase = msg.phase;
    if (msg.gameId) online.gameId = msg.gameId;
    online.clockOffset = (msg.serverTime || Date.now()) - Date.now();
    online.pending = false;
    lastCountdownSecond = null;
    var nowOpp = opponentSeat();
    if (view === 'game' && state && online.phase === 'playing' && state.status === 'playing' && nowOpp && prevOpp) {
      if (wasOppConnected && nowOpp.connected === false) showToast('对方掉线，等待重连中…', 'info');
      else if (!wasOppConnected && nowOpp.connected === true) showToast('对方已重新连接', 'info');
    }
    if (view === 'game' && state) renderAll();
    if (dom.resultDialog.open) refreshResultActions();
  }

  function handleRoomClosed(msg) {
    if (mode !== 'online') return;
    stopConnTimers();
    online.reconnecting = false;
    online.pending = false;
    hideConnOverlay();

    if (msg.final) {
      var wasGameView = view === 'game';
      gameEpoch += 1;
      clearFlip();
      if (resultTimer) { clearTimeout(resultTimer); resultTimer = null; }
      resultDialogPending = false;
      online.phase = 'finished';
      online.roomClosed = true;
      online.gameId = msg.final.gameId;
      online.summary = msg.final.summary;
      online.history = Array.isArray(msg.final.history) ? msg.final.history : [];
      online.outcome = msg.final.outcome;
      online.session = null;
      clearSavedSession();
      setUrlRoom(null);
      if (online.players) {
        var opp = other(online.yourSide);
        online.players[opp] = null;
        if (online.players[online.yourSide]) {
          online.players[online.yourSide].connected = true;
          online.players[online.yourSide].rematch = false;
        }
      }
      state = msg.final.state;
      selectedIndex = null;
      flipIndex = null;
      lastMarks = {};
      focusIndex = 0;
      rebuildLogFromHistory(online.history, online.outcome);
      if (!wasGameView) showView('game');
      else renderTopbar();
      renderAll();
      showToast(msg.message || '对方已离开，本局判你获胜', 'info');
      scheduleResultDialog(prefersReducedMotion() ? 160 : 380);
      return;
    }

    goLobby(msg.message || '房间已解散', 'info');
  }

  function handleLeftRoom(msg) {
    goLobby((msg && msg.message) || '已退出房间', 'info');
  }

  function handleSessionReplaced() {
    online.replaced = true;
    stopConnTimers();
    hideConnOverlay();
    online.reconnecting = false;
    online.bootResuming = false;
    online.session = null;
    clearSavedSession();
    goLobby('该座位已在其他页面恢复，当前页面已退出房间', 'info');
  }

  function handleServerError(msg) {
    var context = msg.context || '';
    var message = msg.message || '操作没有成功，请稍后重试';

    if (context === 'create_room' || context === 'join_room') {
      setLobbyBusy(false);
      showLobbyError(message);
      playSound('error');
      return;
    }

    if (context === 'resume_room') {
      stopConnTimers();
      online.bootResuming = false;
      online.reconnecting = false;
      clearSavedSession();
      hideConnOverlay();
      goLobby();
      showLobbyError(message);
      playSound('error');
      return;
    }

    online.pending = false;
    showToast(message, 'error');
    playSound('error');
    if (mode === 'online' && view === 'game' && state) {
      renderAll();
      if (dom.resultDialog.open) refreshResultActions();
    }
  }

  /* ------------------------------------------------------------------------
   * 大厅 / 等待房
   * ---------------------------------------------------------------------- */

  function setLobbyBusy(busy) {
    lobbyBusy = busy;
    dom.createRoomBtn.disabled = busy || !onlineSupported;
    dom.joinRoomBtn.disabled = busy || !onlineSupported;
    dom.roomCodeInput.disabled = !onlineSupported;
  }

  function showLobbyError(message) {
    dom.lobbyError.textContent = message;
    dom.lobbyError.hidden = false;
  }

  function clearLobbyError() {
    dom.lobbyError.textContent = '';
    dom.lobbyError.hidden = true;
  }

  function goLobby(message, tone) {
    gameEpoch += 1;
    clearFlip();
    if (resultTimer) { clearTimeout(resultTimer); resultTimer = null; }
    resultDialogPending = false;
    stopConnTimers();
    hideConnOverlay();
    closeOpenDialogs();
    resetRoomFields();
    clearSavedSession();
    setUrlRoom(null);
    mode = 'lobby';
    state = null;
    selectedIndex = null;
    flipIndex = null;
    lastMarks = {};
    logEntries = [];
    focusIndex = 0;
    lobbyBusy = false;
    setLobbyBusy(false);
    clearLobbyError();
    dom.roomCodeInput.value = '';
    showView('lobby');
    if (message) showToast(message, tone || 'info');
  }

  function renderWaitingView() {
    dom.waitingCode.textContent = online.code || '----';
    var link = '';
    if (online.code && /^https?:$/.test(window.location.protocol)) {
      link = window.location.origin + window.location.pathname + '?room=' + encodeURIComponent(online.code);
    }
    dom.inviteLinkInput.value = link || '请通过 npm start 打开页面后复制邀请链接';
  }

  function copyText(text, okMessage) {
    if (!text) {
      showToast('暂无可复制的内容', 'error');
      return;
    }
    function done() { showToast(okMessage, 'info'); }
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) done();
        else showToast('复制失败，请手动复制', 'error');
      } catch (err) {
        showToast('复制失败，请手动复制', 'error');
      }
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else {
      fallback();
    }
  }

  function onCreateRoom() {
    if (lobbyBusy || !onlineSupported) return;
    clearLobbyError();
    setLobbyBusy(true);
    connectSocket().then(function () {
      if (!sendSocket({ type: 'create_room' })) throw new Error('offline');
    }).catch(function () {
      setLobbyBusy(false);
      showLobbyError('无法连接服务器，请确认已通过 npm start 启动');
    });
  }

  function onJoinRoom() {
    if (lobbyBusy || !onlineSupported) return;
    var code = normalizeRoomInput(dom.roomCodeInput.value);
    dom.roomCodeInput.value = code;
    if (!isValidRoomCode(code)) {
      showLobbyError('请输入 4 位房间码');
      playSound('error');
      dom.roomCodeInput.focus();
      return;
    }
    clearLobbyError();
    setLobbyBusy(true);
    connectSocket().then(function () {
      if (!sendSocket({ type: 'join_room', code: code })) throw new Error('offline');
    }).catch(function () {
      setLobbyBusy(false);
      showLobbyError('无法连接服务器，请确认已通过 npm start 启动');
    });
  }

  function onRoomCodeInput() {
    var normalized = normalizeRoomInput(dom.roomCodeInput.value);
    if (dom.roomCodeInput.value !== normalized) dom.roomCodeInput.value = normalized;
    if (!dom.lobbyError.hidden) clearLobbyError();
  }

  /* ------------------------------------------------------------------------
   * 在线模式：游戏内操作
   * ---------------------------------------------------------------------- */

  function canActOnline() {
    return mode === 'online' && view === 'game' && online.socketReady && !online.reconnecting &&
      !online.pending && state && state.status === 'playing' && online.phase === 'playing' &&
      state.turn === online.yourSide;
  }

  function sendOnlineReveal(index) {
    if (!canActOnline()) return;
    online.pending = true;
    if (!sendSocket({ type: 'reveal', index: index })) {
      online.pending = false;
      showToast('连接已断开，请稍候重试', 'error');
    }
  }

  function sendOnlineMove(from, to) {
    if (!canActOnline()) return;
    online.pending = true;
    if (!sendSocket({ type: 'move', from: from, to: to })) {
      online.pending = false;
      showToast('连接已断开，请稍候重试', 'error');
    }
  }

  function sendOnlineSurrender() {
    if (mode !== 'online' || !state || state.status !== 'playing') return;
    if (!canActOnline()) {
      showToast('现在还不能认输，请稍候', 'info');
      return;
    }
    online.pending = true;
    if (!sendSocket({ type: 'surrender' })) {
      online.pending = false;
      showToast('连接已断开，请稍候重试', 'error');
    }
  }

  function requestRematch() {
    if (mode !== 'online' || online.phase !== 'finished' || online.roomClosed || online.pending) return;
    var opp = opponentSeat();
    if (!opp) {
      goLobby();
      return;
    }
    if (!opp.connected) {
      showToast('等待对方重连后再开始新对局', 'info');
      return;
    }
    var me = mySeat();
    if (me && me.rematch) return;
    online.pending = true;
    if (!sendSocket({ type: 'rematch', agree: true })) {
      online.pending = false;
      showToast('连接已断开，请稍候重试', 'error');
      return;
    }
    renderControls();
    refreshResultActions();
  }

  function sendLeaveRoom() {
    if (mode !== 'online') return;
    if (online.roomClosed) {
      goLobby();
      return;
    }
    if (!online.session) {
      goLobby();
      return;
    }
    online.pending = true;
    if (!sendSocket({ type: 'leave_room' })) {
      online.pending = false;
      goLobby('与服务器的连接已断开，已返回大厅', 'info');
    }
  }

  function onLeaveRoomClick() {
    if (mode !== 'online') return;
    if (online.roomClosed) {
      goLobby();
      return;
    }
    if (view === 'waiting') {
      sendLeaveRoom();
      return;
    }
    if (state && state.status === 'playing') {
      var info = PLAYER_INFO[online.yourSide] || PLAYER_INFO.red;
      openConfirm({
        seal: info.seal,
        sealClass: online.yourSide === 'blue' ? 'seal-blue' : 'seal-red',
        title: '确定退出房间吗？',
        message: '退出后本局判对方获胜，房间将解散。',
        okText: '退出房间',
        okClass: 'btn-danger-solid',
        cancelText: '继续对局',
        onConfirm: sendLeaveRoom
      });
    } else {
      sendLeaveRoom();
    }
  }

  /* ------------------------------------------------------------------------
   * 游戏内点击与操作分发（统一同屏 / 在线）
   * ---------------------------------------------------------------------- */

  function handleEngineError(result) {
    showToast((result && result.error) || '这一步走不通，请换一种行动', 'error');
    playSound('error');
  }

  function legalTargets(from) {
    if (!state || state.status !== 'playing') return [];
    try {
      return E.getLegalMoves(state, from);
    } catch (err) {
      return [];
    }
  }

  function explainCannotAttack(attacker, defender) {
    if (attacker.kind === 'elephant' && defender.kind === 'rat') {
      return '象吃不了鼠——鼠克象，也不能对拼';
    }
    return '「' + attacker.name + '」比「' + defender.name + '」小，不能吃也不能对拼';
  }

  function onCellClick(index) {
    if (!state || Number.isNaN(index)) return;
    focusIndex = index;
    updateCellTabIndex();

    if (mode === 'online') {
      if (online.reconnecting) {
        showToast('连接已断开，正在重新连接…', 'info');
        return;
      }
      if (view !== 'game' || online.phase !== 'playing' || state.status !== 'playing') {
        if (state.status === 'finished') showToast('对局已经结束，可以再来一局或返回大厅', 'info');
        return;
      }
      if (online.pending) return;
      if (state.turn !== online.yourSide) {
        var opp = opponentSeat();
        if (opp && opp.connected === false) showToast('对方掉线，等待重连中…', 'info');
        else showToast('现在是对方回合，请稍候', 'info');
        return;
      }
      if (!online.socketReady) {
        showToast('连接已断开，请稍候重试', 'info');
        return;
      }
    }

    if (state.status !== 'playing') {
      showToast('对局已经结束，点击「再来一局」重新开始', 'info');
      return;
    }

    var me = mode === 'online' ? online.yourSide : state.turn;
    var piece = state.board[index];

    // 1) 已选中棋子时，点击合法目标 → 执行
    if (selectedIndex !== null) {
      var targets = legalTargets(selectedIndex);
      if (targets.indexOf(index) !== -1) {
        requestMove(selectedIndex, index);
        return;
      }
    }

    // 2) 未翻开的草丛：翻开（无论是否已选中棋子）
    if (piece && !piece.revealed) {
      requestReveal(index);
      return;
    }

    // 3) 空格
    if (!piece) {
      if (selectedIndex !== null) {
        selectedIndex = null;
        renderAll();
      } else {
        showToast('空格不能翻开；请选择一枚己方明棋，再走到相邻空格', 'info');
      }
      return;
    }

    // 4) 已翻开的对方棋子
    if (piece.owner !== me) {
      if (selectedIndex !== null) {
        var attacker = state.board[selectedIndex];
        var distance = Math.abs(E.rowOf(selectedIndex) - E.rowOf(index)) + Math.abs(E.colOf(selectedIndex) - E.colOf(index));
        if (distance !== 1) {
          showToast('只能攻击上下左右相邻的敌子', 'error');
        } else {
          showToast(explainCannotAttack(attacker, piece), 'error');
        }
        playSound('error');
      } else {
        showToast('这是' + PLAYER_INFO[piece.owner].name + '的「' + piece.name + '」，选择己方明棋后才能攻击', 'info');
      }
      return;
    }

    // 5) 己方已翻开的棋子：选中 / 取消选中
    if (selectedIndex === index) {
      selectedIndex = null;
      renderAll();
      return;
    }

    selectedIndex = index;
    renderAll();
    if (legalTargets(index).length === 0) {
      showToast('「' + piece.name + '」周围没有可移动的空格，也没有可攻击的敌子', 'info');
    }
  }

  function requestReveal(index) {
    if (mode === 'online') sendOnlineReveal(index);
    else doLocalReveal(index);
  }

  function requestMove(from, to) {
    if (mode === 'online') sendOnlineMove(from, to);
    else doLocalMove(from, to);
  }

  function requestSurrender() {
    if (mode === 'online') sendOnlineSurrender();
    else doLocalSurrender();
  }

  function openSurrenderConfirm() {
    if (!state || state.status !== 'playing') return;
    if (mode === 'online') {
      if (!canActOnline()) {
        showToast('现在还不能认输，请稍候', 'info');
        return;
      }
      var info = PLAYER_INFO[online.yourSide];
      openConfirm({
        seal: info.seal,
        sealClass: online.yourSide === 'blue' ? 'seal-blue' : 'seal-red',
        title: '确定认输吗？',
        message: '认输后，' + PLAYER_INFO[other(online.yourSide)].name + '将直接获得本局胜利。',
        okText: '确认认输',
        okClass: 'btn-danger-solid',
        cancelText: '继续对局',
        onConfirm: sendOnlineSurrender
      });
      return;
    }
    var player = state.turn;
    openConfirm({
      seal: PLAYER_INFO[player].seal,
      sealClass: player === 'blue' ? 'seal-blue' : 'seal-red',
      title: PLAYER_INFO[player].name + '确定认输吗？',
      message: '认输后，' + PLAYER_INFO[other(player)].name + '将直接获得本局胜利。',
      okText: '确认认输',
      okClass: 'btn-danger-solid',
      cancelText: '继续对局',
      onConfirm: doLocalSurrender
    });
  }

  function onBoardKeydown(event) {
    var key = event.key;
    var row = E.rowOf(focusIndex);
    var col = E.colOf(focusIndex);
    var handled = true;

    if (key === 'ArrowUp') row = Math.max(0, row - 1);
    else if (key === 'ArrowDown') row = Math.min(3, row + 1);
    else if (key === 'ArrowLeft') col = Math.max(0, col - 1);
    else if (key === 'ArrowRight') col = Math.min(3, col + 1);
    else if (key === 'Home') col = 0;
    else if (key === 'End') col = 3;
    else handled = false;

    if (!handled) return;
    event.preventDefault();
    var next = E.indexOf(row, col);
    focusIndex = next;
    updateCellTabIndex();
    cellEls[next].focus();
  }

  /* ------------------------------------------------------------------------
   * 渲染：同屏与在线共用
   * ---------------------------------------------------------------------- */

  function renderAll() {
    if (view !== 'game' || !state) return;
    renderMeta();
    renderScoreboard();
    renderTurnBanner();
    renderBoard();
    renderControls();
  }

  function renderSessionTally() {
    dom.redWins.textContent = String(sessionScore.red);
    dom.blueWins.textContent = String(sessionScore.blue);
    dom.sessionTally.setAttribute('aria-label', '本机累计战绩：红方 ' + sessionScore.red + ' 胜，蓝方 ' + sessionScore.blue + ' 胜');
  }

  function renderMeta() {
    var matchNo = mode === 'online' ? Math.max(1, online.gameId) : matchNumber;
    dom.matchLabel.textContent = '第 ' + matchNo + ' 局';

    if (mode === 'online') {
      dom.tableModeLabel.textContent = '在线对战';
      dom.tableRoomChip.classList.add('room');
      dom.tableRoomChip.textContent = '房间 ' + (online.code || '----');
      dom.roles.red.textContent = online.yourSide === 'red' ? '你' : '对手';
      dom.roles.blue.textContent = online.yourSide === 'blue' ? '你' : '对手';
      dom.versusMode.hidden = true;
      dom.sessionTally.hidden = true;
      dom.versusRoom.hidden = false;
      dom.versusRoomCode.textContent = online.code || '----';
    } else {
      dom.tableModeLabel.textContent = '同屏对战';
      dom.tableRoomChip.classList.remove('room');
      dom.tableRoomChip.textContent = '红方先手';
      dom.roles.red.textContent = '先手';
      dom.roles.blue.textContent = '后手';
      dom.versusMode.hidden = false;
      dom.versusMode.textContent = '同屏对战';
      dom.sessionTally.hidden = false;
      dom.versusRoom.hidden = true;
      renderSessionTally();
    }
  }

  function renderScoreboard() {
    var summary = currentSummary();
    if (!summary) return;
    var playing = state.status === 'playing';
    var finished = state.status === 'finished';
    var draw = finished && (state.winner === null || state.winner === undefined);

    ['red', 'blue'].forEach(function (player) {
      var card = dom.cards[player];
      var s = summary[player] || { alive: 0 };
      var cls = 'player-card';
      var stateText = '等待中';

      if (playing) {
        if (state.turn === player) {
          cls += ' is-active';
          if (mode === 'online') stateText = player === online.yourSide ? '你的回合' : '对方回合';
          else stateText = '行动中';
        } else {
          cls += ' is-idle';
          if (mode === 'online' && player === online.yourSide) stateText = '等待对方';
        }
        if (mode === 'online' && player !== online.yourSide && online.players && online.players[player] && online.players[player].connected === false) {
          cls += ' is-offline';
          stateText = '掉线重连中';
        }
      } else if (finished) {
        if (draw) {
          cls += ' is-draw';
          stateText = '和棋';
        } else if (state.winner === player) {
          cls += ' is-winner';
          stateText = '本局获胜';
        } else {
          cls += ' is-loser';
          stateText = '本局落败';
        }
      }

      card.className = cls;
      card.dataset.player = player;
      dom.counts[player].textContent = String(s.alive);
      dom.states[player].textContent = stateText;
      pipEls[player].forEach(function (pip, index) {
        pip.classList.toggle('is-lost', index >= s.alive);
      });
      card.setAttribute('aria-label', PLAYER_INFO[player].name + '，剩余 ' + s.alive + ' 枚棋子，' + stateText);
    });
  }

  function outcomeSentence(reason, winner) {
    if (reason === 'draw') return '双方最后一枚棋子同归于尽，本局和棋';
    var loser = other(winner);
    if (reason === 'wiped') return PLAYER_INFO[loser].name + '的棋子已全部消失';
    if (reason === 'surrender') return PLAYER_INFO[loser].name + '选择认输，本局结束';
    if (reason === 'stalemate') return PLAYER_INFO[loser].name + '无棋可走，本局结束';
    if (reason === 'forfeit') return PLAYER_INFO[loser].name + '掉线或离开，本局判' + PLAYER_INFO[winner].name + '胜';
    return '本局结束';
  }

  function turnHintText() {
    if (selectedIndex !== null) {
      var piece = state.board[selectedIndex];
      if (piece && piece.revealed && piece.owner === (mode === 'online' ? online.yourSide : state.turn)) {
        var moves = legalTargets(selectedIndex);
        if (moves.length === 0) {
          return '已选「' + piece.name + '」：周围无处可走，可改选其他棋子或翻开草丛';
        }
        var moveCount = 0;
        var eatCount = 0;
        var clashCount = 0;
        moves.forEach(function (to) {
          var target = state.board[to];
          if (!target) moveCount += 1;
          else if (E.canClash(piece.kind, target.kind)) clashCount += 1;
          else eatCount += 1;
        });
        var parts = [];
        if (moveCount > 0) parts.push('可移动 ' + moveCount + ' 格');
        if (eatCount > 0) parts.push('可吃 ' + eatCount + ' 子');
        if (clashCount > 0) parts.push('可对拼 ' + clashCount + ' 子');
        return '已选「' + piece.name + '」：' + parts.join(' · ');
      }
    }
    return '翻开任意一格草丛，或选择己方明棋移动 / 吃子 / 对拼';
  }

  function onlineHintText() {
    if (online.reconnecting) return '正在重新连接服务器…';
    if (!state) return '';
    if (state.status !== 'playing') return outcomeSentence(state.reason, state.winner);
    var opp = opponentSeat();
    var offline = opp && opp.connected === false;
    if (state.turn === online.yourSide) {
      if (selectedIndex !== null) return turnHintText();
      if (offline) return '对方掉线，等待重连（' + secondsLeft(opp) + ' 秒）；你可以先行动';
      return '翻开任意一格草丛，或选择己方明棋移动 / 吃子 / 对拼';
    }
    if (offline) return '对方掉线，等待重连（' + secondsLeft(opp) + ' 秒）…';
    return '等待对方翻阅草丛或落子…';
  }

  function renderTurnBanner() {
    var finished = state.status === 'finished';
    if (finished) {
      var draw = state.winner === null || state.winner === undefined;
      var winner = state.winner;
      dom.turnBanner.className = 'turn-banner is-finished';
      dom.turnBanner.dataset.side = draw ? 'draw' : winner;
      dom.turnSeal.textContent = draw ? '和' : PLAYER_INFO[winner].seal;
      dom.turnTitle.textContent = draw ? '和棋' : PLAYER_INFO[winner].name + '获胜';
      dom.turnHint.textContent = outcomeSentence(state.reason, winner);
      dom.turnStep.textContent = '对局结束';
      return;
    }

    var side = state.turn;
    dom.turnBanner.className = 'turn-banner';
    dom.turnBanner.dataset.side = side;
    dom.turnSeal.textContent = PLAYER_INFO[side].seal;
    dom.turnStep.textContent = '第 ' + (state.ply + 1) + ' 手';

    if (mode === 'online') {
      dom.turnTitle.textContent = online.reconnecting ? '连接中断' : (side === online.yourSide ? '你的回合' : '对方回合');
      dom.turnHint.textContent = onlineHintText();
    } else {
      dom.turnTitle.textContent = PLAYER_INFO[side].name + '回合';
      dom.turnHint.textContent = turnHintText();
    }
  }

  function tokenMarkup(piece, extraClass) {
    return '<span class="token owner-' + piece.owner + (extraClass ? ' ' + extraClass : '') + '" aria-hidden="true">' +
      '<span class="token-base"></span>' +
      '<svg class="token-animal" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><use href="#animal-' + piece.kind + '"></use></svg>' +
      '</span>';
  }

  function grassMarkup(style, extraClass) {
    return '<span class="grass' + (extraClass ? ' ' + extraClass : '') + '" aria-hidden="true" style="' + style + '">' +
      '<svg class="grass-svg" viewBox="0 0 120 112" focusable="false"><use href="#bush-clump"></use></svg>' +
      (extraClass === 'flip-out' ? '' : '<span class="flip-cue">翻开</span>') +
      '</span>';
  }

  function renderBoard() {
    var playing = state.status === 'playing';
    var interactive;
    var me;
    if (mode === 'online') {
      interactive = playing && online.phase === 'playing' && state.turn === online.yourSide &&
        !online.reconnecting && !online.pending && online.socketReady;
      me = online.yourSide;
    } else {
      interactive = playing;
      me = state.turn;
    }

    var targetSet = new Set();
    if (interactive && selectedIndex !== null) {
      var selectedPiece = state.board[selectedIndex];
      if (selectedPiece && selectedPiece.revealed && selectedPiece.owner === me) {
        legalTargets(selectedIndex).forEach(function (to) { targetSet.add(to); });
      }
    }

    dom.board.classList.toggle('is-finished', !playing);

    for (var i = 0; i < E.CELL_COUNT; i += 1) {
      var cell = cellEls[i];
      var piece = state.board[i];
      var row = E.rowOf(i);
      var col = E.colOf(i);
      var classes = ['cell'];
      var html = '';
      var label = E.cellName(i) + '，';
      var tip = '';
      var isTarget = interactive && targetSet.has(i);
      var dataOwner = '';
      var dataKind = '';
      var targetKind = '';

      var variant = GRASS_VARIANTS[(row * 3 + col * 5) % GRASS_VARIANTS.length];
      var grassStyle = '--gr:' + variant.rot + ';--gs:' + variant.scale + ';--gx:' + variant.x + ';--sx:' + variant.sx + ';';

      if (!piece) {
        classes.push('is-empty');
        if (isTarget) {
          classes.push('is-target-move');
          label += '空格，可移动到这里';
          tip = '移动到这里';
        } else {
          label += '空格';
        }
        html = '<svg class="empty-mark" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><use href="#paw-print"></use></svg>';
      } else if (!piece.revealed) {
        classes.push('is-hidden');
        if (playing) {
          label += '草丛覆盖，可翻开';
          tip = '翻开这格草丛（消耗本回合）';
        } else {
          classes.push('is-locked');
          label += '草丛覆盖';
        }
        html = grassMarkup(grassStyle, '');
      } else {
        classes.push('is-revealed', 'owner-' + piece.owner);
        dataOwner = piece.owner;
        dataKind = piece.kind;
        label += PLAYER_INFO[piece.owner].name + '的' + piece.name;

        if (interactive && piece.owner === me) {
          if (legalTargets(i).length > 0) {
            classes.push('is-movable');
            label += '，可行动';
            tip = '选择「' + piece.name + '」';
          } else {
            label += '，暂时无处可走';
          }
        }

        if (interactive && selectedIndex === i) {
          classes.push('is-selected');
          label += '，已选中';
          tip = '点击取消选择';
        }

        if (isTarget) {
          var attacker = state.board[selectedIndex];
          if (attacker && E.canClash(attacker.kind, piece.kind)) {
            classes.push('is-target-clash');
            label += '，可对拼（双方同时消失）';
            tip = '与' + PLAYER_INFO[piece.owner].name + '的「' + piece.name + '」对拼';
            targetKind = 'clash';
          } else {
            classes.push('is-target-capture');
            label += '，可被吃掉';
            tip = '吃掉' + PLAYER_INFO[piece.owner].name + '的「' + piece.name + '」';
            targetKind = 'eat';
          }
        }

        if (flipIndex === i) {
          classes.push('is-flipping');
          html = grassMarkup(grassStyle, 'flip-out') + tokenMarkup(piece, 'flip-in');
        } else {
          html = tokenMarkup(piece, '');
        }
      }

      if (targetKind) {
        html += '<span class="cell-tag ' + (targetKind === 'clash' ? 'clash-tag' : 'eat-tag') + '" aria-hidden="true">' + (targetKind === 'clash' ? '对拼' : '可吃') + '</span>';
      }

      if (lastMarks.from === i) classes.push('is-last-from');
      if (lastMarks.to === i) classes.push('is-last-to');
      if (lastMarks.reveal === i) classes.push('is-last-reveal');

      cell.className = classes.join(' ');
      cell.innerHTML = html;
      cell.setAttribute('aria-label', label);

      if (interactive && selectedIndex === i) cell.setAttribute('aria-selected', 'true');
      else cell.removeAttribute('aria-selected');

      if (tip) cell.setAttribute('title', tip);
      else cell.removeAttribute('title');

      if (dataOwner) {
        cell.dataset.owner = dataOwner;
        cell.dataset.kind = dataKind;
      } else {
        delete cell.dataset.owner;
        delete cell.dataset.kind;
      }
      cell.dataset.revealed = piece && piece.revealed ? 'true' : 'false';
      cell.dataset.state = piece ? (piece.revealed ? 'revealed' : 'hidden') : 'empty';
    }

    updateCellTabIndex();
  }

  function updateCellTabIndex() {
    for (var i = 0; i < cellEls.length; i += 1) {
      cellEls[i].tabIndex = i === focusIndex ? 0 : -1;
    }
  }

  function getRematchUi() {
    if (mode !== 'online') return { text: '再来一局', disabled: false, note: '', key: 'again' };
    if (online.roomClosed) return { text: '返回大厅', disabled: false, note: '对手已离开，房间已解散', key: 'lobby' };
    var opp = opponentSeat();
    if (!opp) return { text: '返回大厅', disabled: false, note: '对手已离开，房间已解散', key: 'lobby' };
    if (!opp.connected) {
      return {
        text: '等待对方重连…',
        disabled: true,
        note: '对方掉线，正在等待重连（' + secondsLeft(opp) + ' 秒）',
        key: 'waiting'
      };
    }
    var me = mySeat() || { rematch: false };
    if (me.rematch) {
      return {
        text: '已同意，等待对方…',
        disabled: true,
        note: opp.rematch ? '正在开始新对局…' : '你已同意再来一局，等待对方回应',
        key: 'voted'
      };
    }
    if (online.pending) return { text: '正在发送…', disabled: true, note: '', key: 'pending' };
    if (opp.rematch) return { text: '同意再来一局', disabled: false, note: '对方想再来一局', key: 'accept' };
    return { text: '再来一局', disabled: false, note: '双方都同意后，将重新随机开局', key: 'ask' };
  }

  function renderControls() {
    var playing = state.status === 'playing';
    var finished = state.status === 'finished';
    var hasSelection = playing && selectedIndex !== null;
    dom.controls.classList.toggle('is-finished', !playing);
    dom.controls.classList.toggle('has-selection', hasSelection);
    dom.cancelSelectBtn.hidden = !hasSelection;
    dom.surrenderBtn.hidden = !playing;
    dom.againBtn.hidden = !finished;

    if (playing) {
      var canSurrender = true;
      if (mode === 'online') {
        canSurrender = online.phase === 'playing' && state.turn === online.yourSide &&
          online.socketReady && !online.reconnecting && !online.pending;
      }
      dom.surrenderBtn.disabled = !canSurrender;
    }

    if (finished) {
      var rem = getRematchUi();
      dom.againLabel.textContent = rem.text;
      dom.againBtn.disabled = rem.disabled;
    }
  }

  /* ------------------------------------------------------------------------
   * 翻转 / 移动 / 对拼 / 吃子动画
   * ---------------------------------------------------------------------- */

  function clearFlip() {
    if (flipTimer) {
      clearTimeout(flipTimer);
      flipTimer = null;
    }
    flipIndex = null;
  }

  function animateMove(from, to) {
    if (prefersReducedMotion()) return;
    var token = cellEls[to].querySelector('.token');
    if (!token || typeof token.animate !== 'function') return;

    var fromRect = cellEls[from].getBoundingClientRect();
    var toRect = cellEls[to].getBoundingClientRect();
    var dx = fromRect.left - toRect.left;
    var dy = fromRect.top - toRect.top;
    var destination = cellEls[to];
    var previousZ = destination.style.zIndex;
    destination.style.zIndex = '7';

    var animation;
    try {
      animation = token.animate([
        { transform: 'translate(' + dx + 'px, ' + dy + 'px) scale(1.02)', offset: 0 },
        { transform: 'translate(' + dx * 0.14 + 'px, ' + dy * 0.14 + 'px) scale(1.07)', offset: 0.82 },
        { transform: 'translate(0, 0) scale(1)', offset: 1 }
      ], {
        duration: 300,
        easing: 'cubic-bezier(0.2, 0.75, 0.25, 1)'
      });
    } catch (err) {
      destination.style.zIndex = previousZ;
      return;
    }

    var cleanup = function () {
      if (destination.style.zIndex === '7') destination.style.zIndex = previousZ;
    };
    if (animation && animation.finished && typeof animation.finished.then === 'function') {
      animation.finished.then(cleanup).catch(cleanup);
    } else {
      setTimeout(cleanup, 340);
    }
  }

  function showImpactBurstDelayed(to, action) {
    if (prefersReducedMotion()) return;
    var epoch = gameEpoch;
    setTimeout(function () {
      if (epoch !== gameEpoch) return;
      showImpactBurst(to, action);
    }, 190);
  }

  function showImpactBurst(to, action) {
    var cell = cellEls[to];
    if (!cell) return;
    var isClash = action.type === 'clash';
    var accent = action.piece.owner === 'red' ? '#ef8b67' : '#5fa9a1';
    var colors = isClash ? ['#f6cf78', '#e8896c', '#9ed07a', '#fff0c2', '#d96f4e'] : ['#f6cf78', '#ef8b67', accent, '#9ed07a', '#fff0c2'];
    var vectors = [
      [-0.62, -0.55, 1], [0.62, -0.55, -1], [-0.45, -0.82, -1], [0.45, -0.82, 1],
      [-0.88, -0.08, 1], [0.88, -0.08, -1], [-0.3, 0.5, -1], [0.34, 0.52, 1]
    ];

    var burst = document.createElement('span');
    burst.className = 'capture-burst' + (isClash ? ' is-clash' : '');
    burst.setAttribute('aria-hidden', 'true');
    var textHtml = isClash
      ? action.piece.name + ' 对 ' + action.captured.name + '<small>同归于尽</small>'
      : action.piece.name + ' 吃 ' + action.captured.name;
    var html = '<span class="burst-ring"></span><span class="burst-text">' + textHtml + '</span>';
    vectors.forEach(function (v, index) {
      var bx = (v[0] * 0.74).toFixed(2);
      var by = (v[1] * 0.74).toFixed(2);
      html += '<span class="burst-particle" style="--bx:calc(var(--cell) * ' + bx + ');--by:calc(var(--cell) * ' + by + ');--br:' + (v[2] * (120 + index * 28)) + 'deg;--bc:' + colors[index % colors.length] + ';"></span>';
    });

    burst.innerHTML = html;
    cell.classList.add('is-impact');
    cell.appendChild(burst);
    setTimeout(function () {
      if (burst.parentNode) burst.parentNode.removeChild(burst);
      cell.classList.remove('is-impact');
    }, 1350);
  }

  function playClashAnimations(from, to, action) {
    if (prefersReducedMotion()) return;
    var fromCell = cellEls[from];
    var toCell = cellEls[to];
    if (!fromCell || !toCell) return;

    var fromRect = fromCell.getBoundingClientRect();
    var toRect = toCell.getBoundingClientRect();
    var boardRect = dom.board.getBoundingClientRect();
    var tokenW = fromRect.width * 0.79;
    var tokenH = fromRect.height * 0.79;
    var midX = (fromRect.left + fromRect.width / 2 + toRect.left + toRect.width / 2) / 2;
    var midY = (fromRect.top + fromRect.height / 2 + toRect.top + toRect.height / 2) / 2;
    var pieces = [
      { rect: fromRect, piece: action.piece },
      { rect: toRect, piece: action.captured }
    ];

    pieces.forEach(function (item) {
      var ghost = document.createElement('span');
      ghost.className = 'clash-ghost';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.style.width = tokenW + 'px';
      ghost.style.height = tokenH + 'px';
      var startLeft = item.rect.left - boardRect.left + (item.rect.width - tokenW) / 2;
      var startTop = item.rect.top - boardRect.top + (item.rect.height - tokenH) / 2;
      ghost.style.left = startLeft + 'px';
      ghost.style.top = startTop + 'px';
      ghost.innerHTML = tokenMarkup(item.piece, '');
      dom.board.appendChild(ghost);

      var midLeft = midX - boardRect.left - tokenW / 2;
      var midTop = midY - boardRect.top - tokenH / 2;
      var dx = midLeft - startLeft;
      var dy = midTop - startTop;
      var dir = item.piece.owner === 'red' ? 1 : -1;

      if (typeof ghost.animate === 'function') {
        var anim = ghost.animate([
          { transform: 'translate(0, 0) scale(1) rotate(0deg)', opacity: 1, offset: 0 },
          { transform: 'translate(' + (dx * 0.86) + 'px, ' + (dy * 0.86) + 'px) scale(1.04) rotate(' + (dir * 10) + 'deg)', opacity: 1, offset: 0.78 },
          { transform: 'translate(' + dx + 'px, ' + dy + 'px) scale(0.45) rotate(' + (dir * 24) + 'deg)', opacity: 0, offset: 1 }
        ], { duration: 420, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'forwards' });
        var cleanup = function () {
          if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
        };
        if (anim && anim.finished && typeof anim.finished.then === 'function') anim.finished.then(cleanup).catch(cleanup);
        else setTimeout(cleanup, 480);
      } else {
        setTimeout(function () {
          if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
        }, 420);
      }
    });

    var epoch = gameEpoch;
    setTimeout(function () {
      if (epoch === gameEpoch) showImpactBurst(to, action);
    }, 330);
  }

  /* ------------------------------------------------------------------------
   * 音效（WebAudio 合成，无外部资源）
   * ---------------------------------------------------------------------- */

  var audioNoiseBuffer = null;

  function getAudioContext() {
    try {
      var Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      if (!audioCtx) audioCtx = new Ctor();
      if (audioCtx.state === 'suspended') {
        var resuming = audioCtx.resume();
        if (resuming && typeof resuming.catch === 'function') resuming.catch(function () {});
      }
      return audioCtx;
    } catch (err) {
      return null;
    }
  }

  function playTone(ctx, fromFreq, toFreq, startOffset, duration, type, peakGain, attack) {
    var start = ctx.currentTime + startOffset;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(Math.max(20, fromFreq), start);
    if (toFreq && toFreq !== fromFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, toFreq), start + duration);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(Math.max(0.0002, peakGain), start + Math.min(attack || 0.01, duration * 0.4));
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + duration + 0.04);
  }

  function playNoise(ctx, startOffset, duration, fromFreq, toFreq, peakGain, filterType, q) {
    var start = ctx.currentTime + startOffset;
    if (!audioNoiseBuffer || audioNoiseBuffer.sampleRate !== ctx.sampleRate) {
      var length = Math.floor(ctx.sampleRate * 0.5);
      audioNoiseBuffer = ctx.createBuffer(1, length, ctx.sampleRate);
      var data = audioNoiseBuffer.getChannelData(0);
      for (var i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1;
    }
    var source = ctx.createBufferSource();
    source.buffer = audioNoiseBuffer;
    var filter = ctx.createBiquadFilter();
    filter.type = filterType || 'bandpass';
    filter.Q.value = q || 1;
    filter.frequency.setValueAtTime(Math.max(40, fromFreq), start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, toFreq), start + duration);
    var gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(Math.max(0.0002, peakGain), start + Math.min(0.015, duration * 0.3));
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    source.start(start);
    source.stop(start + duration + 0.04);
  }

  function playSound(name) {
    if (!soundEnabled) return;
    var ctx = getAudioContext();
    if (!ctx) return;
    try {
      if (name === 'flip') {
        playNoise(ctx, 0, 0.14, 1300, 2500, 0.03, 'bandpass', 1.2);
        playTone(ctx, 520, 780, 0.01, 0.11, 'sine', 0.03, 0.012);
      } else if (name === 'move') {
        playNoise(ctx, 0, 0.05, 760, 480, 0.026, 'bandpass', 1);
        playTone(ctx, 235, 165, 0, 0.09, 'triangle', 0.052, 0.004);
      } else if (name === 'capture') {
        playNoise(ctx, 0, 0.16, 560, 180, 0.052, 'lowpass', 0.8);
        playTone(ctx, 150, 66, 0, 0.2, 'triangle', 0.075, 0.004);
        playTone(ctx, 523.25, 523.25, 0.06, 0.13, 'sine', 0.032, 0.012);
        playTone(ctx, 659.25, 659.25, 0.14, 0.17, 'sine', 0.032, 0.012);
      } else if (name === 'clash') {
        playNoise(ctx, 0, 0.2, 760, 240, 0.056, 'lowpass', 0.9);
        playTone(ctx, 220, 88, 0, 0.24, 'triangle', 0.08, 0.004);
        playTone(ctx, 660, 660, 0.02, 0.12, 'triangle', 0.03, 0.006);
        playTone(ctx, 440, 330, 0.14, 0.24, 'sine', 0.034, 0.012);
      } else if (name === 'win') {
        [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach(function (freq, index) {
          playTone(ctx, freq, freq, index * 0.1, index === 4 ? 0.5 : 0.3, 'triangle', index === 4 ? 0.05 : 0.04, 0.012);
        });
        playTone(ctx, 261.63, 261.63, 0, 0.62, 'sine', 0.026, 0.04);
      } else if (name === 'draw') {
        [392, 440, 523.25].forEach(function (freq, index) {
          playTone(ctx, freq, freq, index * 0.12, 0.38, 'sine', 0.036, 0.02);
        });
      } else if (name === 'error') {
        playTone(ctx, 190, 140, 0, 0.12, 'triangle', 0.036, 0.004);
      }
    } catch (err) { /* 忽略音频错误 */ }
  }

  /* ------------------------------------------------------------------------
   * 轻提示
   * ---------------------------------------------------------------------- */

  var toastShowToken = 0;

  function showToast(message, tone) {
    if (!dom.toast) return;
    toastShowToken += 1;
    var current = toastShowToken;
    dom.toastText.textContent = message;
    dom.toast.dataset.tone = tone || 'info';
    dom.toastIcon.textContent = tone === 'error' ? '!' : 'i';
    dom.toast.classList.add('is-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastTimer = null;
      if (current === toastShowToken) dom.toast.classList.remove('is-visible');
    }, 2600);
  }

  /* ------------------------------------------------------------------------
   * 战报
   * ---------------------------------------------------------------------- */

  function addLog(entry) {
    logEntries.forEach(function (item) { item.isNew = false; });
    entry.isNew = true;
    logEntries.unshift(entry);
    renderLog();
  }

  function rebuildLogFromHistory(history, outcome) {
    var entries = [{ type: 'start' }];
    (history || []).forEach(function (action) {
      entries.push({ type: action.type, action: action, ply: action.ply });
    });
    if (outcome) entries.push({ type: 'end', outcome: outcome });
    logEntries = entries.reverse();
    if (logEntries.length) logEntries[0].isNew = true;
    renderLog();
  }

  function logDetailForAction(entry) {
    var a = entry.action;
    var no = pad2(entry.ply || a.ply || 0);
    if (a.type === 'reveal') {
      return {
        no: no,
        cls: 'log-reveal',
        body: sideHtml(a.by) + ' 翻开 <span class="cell-code">' + a.cell + '</span>，是 ' + pieceChip(a.piece, true)
      };
    }
    if (a.type === 'move') {
      return {
        no: no,
        cls: 'log-move',
        body: sideHtml(a.by) + ' 移动 ' + pieceChip(a.piece, false) + ' <span class="log-arrow">' + a.fromCell + ' → ' + a.toCell + '</span>'
      };
    }
    if (a.type === 'capture') {
      return {
        no: no,
        cls: 'log-capture',
        body: sideHtml(a.by) + ' ' + pieceChip(a.piece, false) + ' 吃掉 ' + pieceChip(a.captured, true) + ' <span class="log-arrow">' + a.fromCell + ' → ' + a.toCell + '</span>'
      };
    }
    if (a.type === 'clash') {
      return {
        no: no,
        cls: 'log-clash',
        body: sideHtml(a.by) + ' ' + pieceChip(a.piece, false) + ' 对拼 ' + pieceChip(a.captured, true) + '，同归于尽 <span class="log-arrow">' + a.fromCell + ' → ' + a.toCell + '</span>'
      };
    }
    if (a.type === 'surrender') {
      return {
        no: no,
        cls: 'log-surrender',
        body: sideHtml(a.by) + ' 选择认输'
      };
    }
    return { no: no, cls: '', body: '' };
  }

  function logDetailForEnd(outcome) {
    if (outcome.reason === 'draw') {
      return {
        no: iconSvg('trophy'),
        cls: 'log-end',
        body: '双方同归于尽 <span class="log-arrow">·</span> 和棋'
      };
    }
    var winner = outcome.winner;
    var loser = other(winner);
    var detail;
    if (outcome.reason === 'wiped') detail = sideHtml(loser) + '棋子全灭';
    else if (outcome.reason === 'stalemate') detail = sideHtml(loser) + '无棋可走';
    else if (outcome.reason === 'forfeit') detail = sideHtml(loser) + '掉线或离开';
    else detail = '对方认输';
    return {
      no: iconSvg('trophy'),
      cls: 'log-end',
      body: sideHtml(winner) + ' 获胜 <span class="log-arrow">·</span> ' + detail
    };
  }

  function formatLogEntry(entry) {
    if (entry.type === 'start') {
      return {
        no: iconSvg('leaf'),
        cls: 'log-start',
        body: '新对局开始 <span class="log-arrow">·</span> 16 枚棋子已随机藏入草丛'
      };
    }
    if (entry.type === 'end') return logDetailForEnd(entry.outcome);
    return logDetailForAction(entry);
  }

  function renderLog() {
    dom.logList.innerHTML = logEntries.map(function (entry) {
      var info = formatLogEntry(entry);
      return '<li class="log-item ' + info.cls + (entry.isNew ? ' is-new' : '') + '">' +
        '<span class="log-no">' + info.no + '</span>' +
        '<div class="log-body">' + info.body + '</div>' +
        '</li>';
    }).join('');
    dom.logCount.textContent = logEntries.length + ' 条';
    dom.logList.scrollTop = 0;
  }

  /* ------------------------------------------------------------------------
   * 弹窗：规则 / 确认 / 结算
   * ---------------------------------------------------------------------- */

  function closeOpenDialogs() {
    [dom.rulesDialog, dom.confirmDialog, dom.resultDialog].forEach(function (dialog) {
      if (dialog && dialog.open) dialog.close('closed');
    });
  }

  function closeResultDialogQuietly() {
    if (dom.resultDialog.open) dom.resultDialog.close('reset');
  }

  function openConfirm(config) {
    pendingConfirm = typeof config.onConfirm === 'function' ? config.onConfirm : null;
    dom.confirmSeal.textContent = config.seal || '?';
    dom.confirmSeal.className = 'confirm-seal' + (config.sealClass ? ' ' + config.sealClass : '');
    dom.confirmTitle.textContent = config.title || '';
    dom.confirmMessage.textContent = config.message || '';
    dom.confirmOk.textContent = config.okText || '确定';
    dom.confirmOk.className = 'btn ' + (config.okClass || 'btn-danger-solid');
    dom.confirmCancel.textContent = config.cancelText || '再想想';
    if (!dom.confirmDialog.open) dom.confirmDialog.showModal();
    dom.confirmCancel.focus({ preventScroll: true });
  }

  function cancelConfirm() {
    pendingConfirm = null;
    if (dom.confirmDialog.open) dom.confirmDialog.close('cancel');
  }

  function scheduleResultDialog(delay) {
    if (!state || state.status !== 'finished') return;
    var epoch = gameEpoch;
    if (resultTimer) clearTimeout(resultTimer);
    resultTimer = setTimeout(function () {
      resultTimer = null;
      if (epoch !== gameEpoch || !state || state.status !== 'finished') return;
      openResultDialog();
    }, delay);
  }

  function flushPendingResult() {
    if (!resultDialogPending) return;
    if (dom.rulesDialog.open || dom.confirmDialog.open) return;
    resultDialogPending = false;
    if (state && state.status === 'finished' && !dom.resultDialog.open) openResultDialog();
  }

  function renderConfetti(theme) {
    var colors = CONFETTI_COLORS[theme] || CONFETTI_COLORS.red;
    var html = '';
    for (var i = 0; i < 24; i += 1) {
      var left = (Math.random() * 100).toFixed(1);
      var w = (5 + Math.random() * 5).toFixed(1);
      var h = (8 + Math.random() * 7).toFixed(1);
      var drift = ((Math.random() * 2 - 1) * 76).toFixed(0);
      var rot = ((Math.random() * 2 - 1) * 540 + (Math.random() < 0.5 ? 180 : 0)).toFixed(0);
      var duration = (2.8 + Math.random() * 1.8).toFixed(2);
      var delay = (Math.random() * 0.7).toFixed(2);
      html += '<span class="confetti-leaf" style="--x:' + left + '%;--w:' + w + 'px;--h:' + h + 'px;--c:' + colors[i % colors.length] +
        ';--drift:' + drift + 'px;--rot:' + rot + 'deg;--dur:' + duration + 's;--delay:' + delay + 's"></span>';
    }
    dom.resultConfetti.innerHTML = html;
  }

  function refreshResultActions() {
    if (!dom.resultDialog.open) return;
    var ui = getRematchUi();
    dom.playAgainBtn.textContent = ui.text;
    dom.playAgainBtn.disabled = ui.disabled;
    if (mode === 'online') {
      dom.resultNote.hidden = !ui.note;
      dom.resultNote.textContent = ui.note || '';
      dom.resultNote.dataset.tone = (ui.key === 'waiting' || ui.key === 'voted' || ui.key === 'pending') ? 'warn' : '';
    } else {
      dom.resultNote.hidden = true;
      dom.resultNote.textContent = '';
    }
  }

  function openResultDialog() {
    if (!state || state.status !== 'finished') return;
    if (dom.rulesDialog.open || dom.confirmDialog.open) {
      resultDialogPending = true;
      return;
    }
    var reason = state.reason;
    var winner = state.winner;
    var draw = winner === null || winner === undefined;
    var theme = draw ? 'draw' : winner;

    dom.resultCard.dataset.winner = theme;
    dom.resultSeal.textContent = draw ? '和' : PLAYER_INFO[winner].seal;
    dom.resultTitle.textContent = draw ? '和棋' : PLAYER_INFO[winner].name + '获胜！';
    dom.resultReason.textContent = outcomeSentence(reason, winner);
    dom.statWinner.textContent = draw ? '和棋' : PLAYER_INFO[winner].name;
    dom.statReason.textContent = REASON_SHORT[reason] || '对局结束';
    dom.statPlies.textContent = state.ply + ' 手';
    renderConfetti(theme);
    if (!dom.resultDialog.open) dom.resultDialog.showModal();
    refreshResultActions();
    if (!dom.playAgainBtn.disabled) dom.playAgainBtn.focus({ preventScroll: true });
    else dom.inspectBtn.focus({ preventScroll: true });
    playSound(draw ? 'draw' : 'win');
  }

  function onPrimaryResultAction() {
    if (mode === 'local') {
      startLocalGame({ initial: false });
      return;
    }
    if (mode === 'online') {
      var ui = getRematchUi();
      if (ui.key === 'lobby') goLobby();
      else if (ui.key === 'ask' || ui.key === 'accept') requestRematch();
    }
  }

  /* ------------------------------------------------------------------------
   * 倒计时刷新（对手掉线等待重连）
   * ---------------------------------------------------------------------- */

  function tickCountdown() {
    if (mode !== 'online' || view !== 'game' || !state) return;
    if (!online.players || state.status !== 'playing') return;
    var opp = opponentSeat();
    if (!opp || opp.connected !== false) {
      lastCountdownSecond = null;
      return;
    }
    var sec = secondsLeft(opp);
    if (sec === lastCountdownSecond) return;
    lastCountdownSecond = sec;
    renderTurnBanner();
    renderScoreboard();
    if (dom.resultDialog.open) refreshResultActions();
  }

  /* ------------------------------------------------------------------------
   * 事件绑定与启动
   * ---------------------------------------------------------------------- */

  function bindEvents() {
    dom.board.addEventListener('click', function (event) {
      var cell = event.target.closest ? event.target.closest('.cell') : null;
      if (!cell || !dom.board.contains(cell)) return;
      onCellClick(Number(cell.dataset.index));
    });
    dom.board.addEventListener('keydown', onBoardKeydown);
    dom.board.addEventListener('focusin', function (event) {
      var cell = event.target.closest ? event.target.closest('.cell') : null;
      if (!cell) return;
      focusIndex = Number(cell.dataset.index);
      updateCellTabIndex();
    });

    dom.soundBtn.addEventListener('click', toggleSound);
    dom.rulesBtn.addEventListener('click', function () {
      if (!dom.rulesDialog.open) dom.rulesDialog.showModal();
    });
    dom.switchModeBtn.addEventListener('click', onSwitchModeRequest);
    dom.restartBtn.addEventListener('click', onRestartRequest);
    dom.leaveRoomBtn.addEventListener('click', onLeaveRoomClick);
    dom.surrenderBtn.addEventListener('click', openSurrenderConfirm);
    dom.againBtn.addEventListener('click', onPrimaryResultAction);
    dom.cancelSelectBtn.addEventListener('click', function () {
      if (selectedIndex !== null) {
        selectedIndex = null;
        renderAll();
      }
    });

    // 大厅
    dom.createRoomBtn.addEventListener('click', onCreateRoom);
    dom.joinRoomBtn.addEventListener('click', onJoinRoom);
    dom.roomCodeInput.addEventListener('input', onRoomCodeInput);
    dom.roomCodeInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        onJoinRoom();
      }
    });
    dom.startLocalBtn.addEventListener('click', enterLocalMode);

    // 等待房
    dom.copyCodeBtn.addEventListener('click', function () {
      copyText(online.code || '', '房间码已复制');
    });
    dom.copyLinkBtn.addEventListener('click', function () {
      var link = dom.inviteLinkInput.value;
      if (!/^https?:/.test(link)) {
        showToast('请通过 npm start 打开页面后复制链接', 'error');
        return;
      }
      copyText(link, '邀请链接已复制');
    });
    dom.cancelWaitingBtn.addEventListener('click', sendLeaveRoom);

    // 连接遮罩
    dom.connCancelBtn.addEventListener('click', cancelReconnectAndReturn);

    // 规则弹窗
    Array.prototype.forEach.call(document.querySelectorAll('[data-close-rules]'), function (btn) {
      btn.addEventListener('click', function () {
        if (dom.rulesDialog.open) dom.rulesDialog.close('close');
      });
    });
    dom.rulesDialog.addEventListener('click', function (event) {
      if (event.target === dom.rulesDialog) dom.rulesDialog.close('backdrop');
    });
    dom.rulesDialog.addEventListener('close', flushPendingResult);

    // 确认弹窗
    dom.confirmCancel.addEventListener('click', cancelConfirm);
    dom.confirmOk.addEventListener('click', function () {
      var callback = pendingConfirm;
      pendingConfirm = null;
      if (dom.confirmDialog.open) dom.confirmDialog.close('confirm');
      if (typeof callback === 'function') callback();
    });
    dom.confirmDialog.addEventListener('click', function (event) {
      if (event.target === dom.confirmDialog) cancelConfirm();
    });
    dom.confirmDialog.addEventListener('close', function () {
      pendingConfirm = null;
      flushPendingResult();
    });

    // 结算弹窗
    dom.playAgainBtn.addEventListener('click', onPrimaryResultAction);
    dom.inspectBtn.addEventListener('click', function () {
      if (dom.resultDialog.open) dom.resultDialog.close('inspect');
    });
    dom.resultDialog.addEventListener('click', function (event) {
      if (event.target === dom.resultDialog) dom.resultDialog.close('backdrop');
    });

    // Esc：没有弹窗时取消棋子选中
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (dom.rulesDialog.open || dom.confirmDialog.open || dom.resultDialog.open) return;
      if (selectedIndex !== null) {
        selectedIndex = null;
        if (view === 'game' && state) renderAll();
      }
    });
  }

  function toggleSound() {
    soundEnabled = !soundEnabled;
    applySoundUi();
    saveSound();
    if (soundEnabled) {
      playSound('flip');
      showToast('音效已开启', 'info');
    } else {
      showToast('音效已关闭', 'info');
    }
  }

  function applySoundUi() {
    dom.soundIconUse.setAttribute('href', soundEnabled ? '#icon-sound-on' : '#icon-sound-off');
    dom.soundBtn.setAttribute('aria-pressed', soundEnabled ? 'true' : 'false');
    dom.soundBtn.setAttribute('aria-label', soundEnabled ? '关闭音效' : '开启音效');
    dom.soundBtn.title = soundEnabled ? '关闭音效' : '开启音效';
    dom.soundBtn.classList.toggle('is-off', !soundEnabled);
  }

  function init() {
    buildBoard();
    buildPips();
    buildRankChain(dom.rankChain);
    buildRankChain(dom.rulesChain);
    bindEvents();
    applySoundUi();
    renderSessionTally();

    if (typeof window.ResizeObserver === 'function') {
      var observer = new ResizeObserver(function () { updateCellSize(); });
      observer.observe(dom.board);
    } else {
      window.addEventListener('resize', updateCellSize);
    }

    window.setInterval(tickCountdown, 400);

    if (!onlineSupported) {
      dom.lobbyOfflineNote.hidden = false;
      setLobbyBusy(false);
      siteBootLobby();
      return;
    }

    var params = new URLSearchParams(window.location.search);
    var urlRoom = normalizeRoomInput(params.get('room') || '');
    dom.roomCodeInput.value = urlRoom;

    var saved = readSavedSession();
    if (saved) {
      bootResume(saved);
      return;
    }

    siteBootLobby();
    if (isValidRoomCode(urlRoom)) {
      window.setTimeout(function () { dom.roomCodeInput.focus(); }, 60);
    }
  }

  function siteBootLobby() {
    mode = 'lobby';
    state = null;
    showView('lobby');
    setLobbyBusy(false);
  }

  init();
})();
