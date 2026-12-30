'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');

const at = (row, col) => row * 4 + col;

/** 快速搭建测试局面（默认红方行动、对局进行中）。 */
function rig(entries, extra = {}) {
  const board = Array(16).fill(null);
  for (const [row, col, owner, kind, revealed = true] of entries) {
    board[at(row, col)] = E.makePiece(owner, kind, revealed);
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

function hiddenFiller(row = 3, col = 3, owner = 'blue', kind = 'cat') {
  return [row, col, owner, kind, false];
}

function assertIntegrity(state) {
  assert.equal(state.board.length, 16);
  const ids = new Set();
  for (const piece of state.board) {
    if (!piece) continue;
    assert.equal(piece.id, `${piece.owner}-${piece.kind}`);
    assert.equal(piece.rank, E.RANKS[piece.kind]);
    assert.equal(piece.name, E.SPECIES_BY_KIND[piece.kind].name);
    assert.equal(typeof piece.revealed, 'boolean');
    assert.ok(!ids.has(piece.id), `棋子重复出现：${piece.id}`);
    ids.add(piece.id);
  }
  assert.ok(E.PLAYERS.includes(state.turn));
  assert.ok(Number.isInteger(state.ply) && state.ply >= 0);
  if (state.status === 'playing') {
    assert.equal(state.winner, null);
    assert.equal(state.reason, null);
  } else {
    assert.equal(state.status, 'finished');
    assert.ok(['wiped', 'stalemate', 'surrender', 'draw'].includes(state.reason));
    if (state.reason === 'draw') {
      assert.equal(state.winner, null);
    } else {
      assert.ok(E.PLAYERS.includes(state.winner));
    }
  }
}

test('棋子与相克顺序遵循经典斗兽棋', () => {
  assert.deepEqual(
    E.STRONGEST_FIRST.map((s) => s.name),
    ['象', '狮', '虎', '豹', '狼', '狗', '猫', '鼠']
  );
  assert.deepEqual(
    E.STRONGEST_FIRST.map((s) => s.rank),
    [8, 7, 6, 5, 4, 3, 2, 1]
  );
  assert.equal(E.SPECIES.length, 8);
  assert.equal(E.RANKS.rat, 1);
  assert.equal(E.RANKS.elephant, 8);
});

test('开局：16 枚棋子全部藏在草丛中，红方先手', () => {
  const state = E.createGame();
  assertIntegrity(state);
  assert.equal(state.status, 'playing');
  assert.equal(state.turn, 'red');
  assert.equal(state.ply, 0);
  assert.equal(state.board.filter(Boolean).length, 16);
  assert.ok(state.board.every((p) => p && p.revealed === false));

  for (const owner of E.PLAYERS) {
    const mine = state.board.filter((p) => p.owner === owner);
    assert.equal(mine.length, 8);
    assert.deepEqual(
      mine.map((p) => p.kind).sort(),
      E.SPECIES.map((s) => s.kind).sort()
    );
  }

  const summary = E.getSummary(state);
  assert.deepEqual(summary.red, { alive: 8, revealed: 0, hidden: 8 });
  assert.deepEqual(summary.blue, { alive: 8, revealed: 0, hidden: 8 });
  assert.equal(summary.hiddenTotal, 16);
  assert.equal(summary.empty, 0);
});

test('开局分布随机：不同随机序列给出不同排列，相同序列可复现', () => {
  const constant = (v) => () => v;
  const a = E.createGame({ rng: constant(0.999999) });
  const b = E.createGame({ rng: constant(0) });
  const c = E.createGame(constant(0));
  const d = E.createGame(constant(0.42));
  const e = E.createGame(constant(0.42));

  assert.notDeepEqual(a.board.map((p) => p.id), b.board.map((p) => p.id));
  assert.notDeepEqual(d.board.map((p) => p.id), b.board.map((p) => p.id));
  assert.deepEqual(c.board.map((p) => p.id), b.board.map((p) => p.id));
  assert.deepEqual(e.board.map((p) => p.id), d.board.map((p) => p.id));
  assert.deepEqual(new Set(a.board.map((p) => p.id)).size, 16);
  assert.deepEqual(new Set(d.board.map((p) => p.id)).size, 16);
  assert.ok(E.createGame().board.every((p) => p && p.revealed === false));
});

test('相克矩阵：大兽吃小兽，鼠吃象，象不能吃鼠，同级触发对拼', () => {
  for (const attacker of E.SPECIES) {
    for (const defender of E.SPECIES) {
      let expectedCapture;
      if (attacker.kind === defender.kind) {
        expectedCapture = false;
      } else if (attacker.kind === 'rat' && defender.kind === 'elephant') {
        expectedCapture = true;
      } else if (attacker.kind === 'elephant' && defender.kind === 'rat') {
        expectedCapture = false;
      } else {
        expectedCapture = attacker.rank > defender.rank;
      }
      const expectedClash = attacker.rank === defender.rank;
      const expectedResolve = expectedCapture ? 'capture' : (expectedClash ? 'clash' : null);
      assert.equal(
        E.canCapture(attacker.kind, defender.kind),
        expectedCapture,
        `${attacker.name} 吃 ${defender.name}`
      );
      assert.equal(
        E.canClash(attacker.kind, defender.kind),
        expectedClash,
        `${attacker.name} 对拼 ${defender.name}`
      );
      assert.equal(
        E.resolveAttack(attacker.kind, defender.kind),
        expectedResolve,
        `${attacker.name} vs ${defender.name}`
      );
    }
  }
  assert.equal(E.canCapture('rat', 'elephant'), true);
  assert.equal(E.canCapture('elephant', 'rat'), false);
  assert.equal(E.canCapture('rat', 'rat'), false);
  assert.equal(E.canCapture('lion', 'tiger'), true);
  assert.equal(E.canCapture('tiger', 'lion'), false);
  assert.equal(E.canCapture('nope', 'rat'), false);
  assert.equal(E.canClash('rat', 'rat'), true);
  assert.equal(E.canClash('elephant', 'elephant'), true);
  assert.equal(E.canClash('rat', 'cat'), false);
  assert.equal(E.canClash('nope', 'rat'), false);
  assert.equal(E.resolveAttack('rat', 'rat'), 'clash');
  assert.equal(E.resolveAttack('rat', 'elephant'), 'capture');
  assert.equal(E.resolveAttack('elephant', 'rat'), null);
});

test('翻开任意一格：可能翻出己方或对方棋子，消耗一回合并换手', () => {
  const start = E.createGame({ rng: () => 0.31 });
  const expected = start.board[5];

  const result = E.revealPiece(start, 5);
  assert.equal(result.ok, true);
  assert.equal(result.outcome, null);
  assert.equal(result.action.type, 'reveal');
  assert.equal(result.action.by, 'red');
  assert.equal(result.action.index, 5);
  assert.equal(result.action.cell, 'B2');
  assert.equal(result.action.piece.owner, expected.owner);
  assert.equal(result.action.piece.kind, expected.kind);
  assert.equal(result.action.piece.revealed, true);

  // 原状态不被修改
  assert.equal(start.board[5].revealed, false);
  assert.equal(start.turn, 'red');
  assert.equal(start.ply, 0);

  const next = result.state;
  assertIntegrity(next);
  assert.equal(next.turn, 'blue');
  assert.equal(next.ply, 1);
  assert.equal(next.board[5].revealed, true);
  assert.equal(next.board[5].id, expected.id);
  assert.equal(E.getSummary(next).hiddenTotal, 15);
  assert.equal(E.getSummary(next)[expected.owner].revealed, 1);
});

test('翻开操作非法输入会被拒绝', () => {
  const start = E.createGame();

  assert.equal(E.revealPiece(start, -1).code, 'INVALID_INDEX');
  assert.equal(E.revealPiece(start, 16).code, 'INVALID_INDEX');
  assert.equal(E.revealPiece(start, 1.5).code, 'INVALID_INDEX');
  assert.equal(E.revealPiece(start, '2').code, 'INVALID_INDEX');

  const first = E.revealPiece(start, 0);
  assert.equal(E.revealPiece(first.state, 0).code, 'ALREADY_REVEALED');

  const blank = rig([]);
  assert.equal(E.revealPiece(blank, 3).code, 'NO_PIECE');
});

test('所有格子初始都有棋子，因此开局只能翻开；翻开的棋子下回合起才能移动', () => {
  const start = E.createGame();
  assert.equal(E.getLegalActions(start, 'red').every((a) => a.type === 'reveal'), true);

  // 找出红方棋子所在格，翻开它（由红方翻开自己的棋子）
  const redIndex = start.board.findIndex((p) => p.owner === 'red');
  const revealed = E.revealPiece(start, redIndex).state;
  // 轮到蓝方，红方棋子不能被蓝方移动
  assert.equal(E.getLegalMoves(revealed, redIndex).length, 0);
  const illegal = E.movePiece(revealed, redIndex, E.neighborsOf(redIndex)[0]);
  assert.notEqual(illegal.ok, true);

  // 蓝方随便翻开一格后轮到红方，若相邻为空才能移动
  const blueIndex = revealed.board.findIndex((p) => !p.revealed && p.owner === 'blue');
  const afterBlue = E.revealPiece(revealed, blueIndex).state;
  assert.equal(afterBlue.turn, 'red');
  const redMoves = E.getLegalMoves(afterBlue, redIndex);
  assert.ok(Array.isArray(redMoves));
});

test('邻居与坐标：仅上下左右相邻，坐标 A1~D4', () => {
  assert.deepEqual([...E.neighborsOf(0)], [4, 1]);
  assert.deepEqual([...E.neighborsOf(15)], [11, 14]);
  assert.deepEqual([...E.neighborsOf(5)].sort((a, b) => a - b), [1, 4, 6, 9]);
  assert.deepEqual(E.neighborsOf(-1), []);
  assert.equal(E.cellName(0), 'A1');
  assert.equal(E.cellName(5), 'B2');
  assert.equal(E.cellName(15), 'D4');
  assert.equal(E.cellName(99), '');
  assert.equal(E.indexOf(2, 3), 11);
});

test('移动：只能移动己方已翻开的棋子，走相邻空格，回合换手', () => {
  const state = rig([
    [1, 1, 'red', 'tiger'],
    hiddenFiller(3, 3, 'blue', 'cat')
  ]);
  const result = E.movePiece(state, at(1, 1), at(1, 2));
  assert.equal(result.ok, true);
  assert.equal(result.action.type, 'move');
  assert.equal(result.action.by, 'red');
  assert.equal(result.action.from, 5);
  assert.equal(result.action.to, 6);
  assert.equal(result.action.fromCell, 'B2');
  assert.equal(result.action.toCell, 'C2');
  assert.equal(result.action.piece.kind, 'tiger');
  assert.equal(result.action.captured, undefined);
  assert.equal(result.outcome, null);

  const next = result.state;
  assert.equal(next.board[5], null);
  assert.equal(next.board[6].id, 'red-tiger');
  assert.equal(next.turn, 'blue');
  assert.equal(next.ply, 1);
  assert.equal(state.board[5].id, 'red-tiger'); // 原状态不变
  assertIntegrity(next);
});

test('移动非法：未翻开、非己方、斜走、原地、己方占位、越界都会被拒绝', () => {
  const state = rig([
    [0, 0, 'red', 'lion', false],
    [0, 3, 'red', 'tiger', true],
    [2, 2, 'red', 'wolf', true],
    [2, 3, 'blue', 'dog', false]
  ], { turn: 'blue' });

  // 蓝方回合：红方棋子不能动
  assert.equal(E.movePiece(state, at(0, 3), at(0, 2)).code, 'NOT_YOUR_PIECE');
  // 未翻开的己方棋子不能动
  assert.equal(E.movePiece(state, at(2, 3), at(2, 2)).code, 'NOT_REVEALED');

  const redTurn = { ...state, turn: 'red' };
  assert.equal(E.movePiece(redTurn, at(2, 2), at(2, 2)).code, 'SAME_CELL');
  assert.equal(E.movePiece(redTurn, at(0, 3), at(1, 2)).code, 'NOT_ADJACENT');
  assert.equal(E.movePiece(redTurn, at(0, 3), at(2, 3)).code, 'NOT_ADJACENT');
  assert.equal(E.movePiece(redTurn, at(2, 2), at(2, 3)).code, 'TARGET_HIDDEN');
  assert.equal(E.movePiece(redTurn, at(0, 3), at(2, 2)).code, 'NOT_ADJACENT');
  assert.equal(E.movePiece(redTurn, at(0, 3), -1).code, 'INVALID_INDEX');
  assert.equal(E.movePiece(redTurn, at(1, 0), at(1, 1)).code, 'NO_PIECE');
  assert.equal(E.movePiece(redTurn, at(0, 3), 99).code, 'INVALID_INDEX');

  // 相邻己方棋子
  const ownBlock = rig([
    [1, 1, 'red', 'lion'],
    [1, 2, 'red', 'wolf'],
    hiddenFiller(3, 3, 'blue', 'cat')
  ]);
  assert.equal(E.movePiece(ownBlock, at(1, 1), at(1, 2)).code, 'TARGET_OWN');
});

test('吃子：只能吃相邻、已翻开且更小的敌子', () => {
  const state = rig([
    [1, 1, 'red', 'lion'],
    [1, 2, 'blue', 'wolf'],
    [2, 1, 'blue', 'elephant'],
    [0, 1, 'blue', 'lion'],
    hiddenFiller(3, 3, 'blue', 'cat'),
    hiddenFiller(3, 0, 'red', 'rat')
  ]);

  // 同级不是“吃子”，而是对拼（另有专门测试）
  const equalAttack = E.movePiece(state, at(1, 1), at(0, 1));
  assert.equal(equalAttack.ok, true);
  assert.equal(equalAttack.action.type, 'clash');
  // 不能吃更大的
  const bigger = E.movePiece(state, at(1, 1), at(2, 1));
  assert.equal(bigger.ok, false);
  assert.equal(bigger.code, 'CANNOT_CAPTURE');
  assert.match(bigger.error, /不能吃也不能对拼/);

  // 可以吃更小的
  const result = E.movePiece(state, at(1, 1), at(1, 2));
  assert.equal(result.ok, true);
  assert.equal(result.action.type, 'capture');
  assert.equal(result.action.piece.kind, 'lion');
  assert.equal(result.action.captured.kind, 'wolf');
  assert.equal(result.action.captured.owner, 'blue');
  assert.equal(result.state.board[at(1, 1)], null);
  assert.equal(result.state.board[at(1, 2)].id, 'red-lion');
  assert.equal(result.state.board.filter((p) => p && p.id === 'blue-wolf').length, 0);
  assert.equal(result.state.turn, 'blue');
  assert.equal(result.outcome, null);

  // 原始状态完全未被修改
  assert.equal(state.board[at(1, 1)].id, 'red-lion');
  assert.equal(state.board[at(1, 2)].id, 'blue-wolf');
});

test('鼠吃象、象不能吃鼠', () => {
  const ratVsElephant = rig([
    [0, 0, 'red', 'rat'],
    [0, 1, 'blue', 'elephant'],
    hiddenFiller(3, 3, 'blue', 'dog'),
    hiddenFiller(3, 0, 'red', 'cat')
  ]);
  const win = E.movePiece(ratVsElephant, at(0, 0), at(0, 1));
  assert.equal(win.ok, true);
  assert.equal(win.action.type, 'capture');
  assert.equal(win.action.captured.kind, 'elephant');
  assert.equal(win.state.board[at(0, 1)].id, 'red-rat');
  assert.equal(win.state.board[at(0, 0)], null);

  const elephantVsRat = rig([
    [0, 0, 'red', 'elephant'],
    [0, 1, 'blue', 'rat'],
    hiddenFiller(3, 3, 'blue', 'dog')
  ]);
  const lose = E.movePiece(elephantVsRat, at(0, 0), at(0, 1));
  assert.equal(lose.ok, false);
  assert.equal(lose.code, 'CANNOT_CAPTURE');
  assert.match(lose.error, /象吃不了鼠/);
  assert.match(lose.error, /鼠克象/);
  assert.match(lose.error, /也不能对拼/);
});

test('同级对拼：两枚同级棋子同时消失，目标格留空', () => {
  const state = rig([
    [1, 1, 'red', 'tiger'],     // B2
    [1, 2, 'blue', 'tiger'],    // C2（同级）
    hiddenFiller(3, 0, 'red', 'cat'),
    hiddenFiller(3, 3, 'blue', 'cat')
  ]);
  // 对拼目标也属于合法“移动/攻击”目标
  assert.ok(E.getLegalMoves(state, at(1, 1)).includes(at(1, 2)));

  const result = E.movePiece(state, at(1, 1), at(1, 2));
  assert.equal(result.ok, true);
  assert.equal(result.action.type, 'clash');
  assert.equal(result.action.clash, true);
  assert.equal(result.action.piece.id, 'red-tiger');
  assert.equal(result.action.captured.id, 'blue-tiger');
  assert.equal(result.action.fromCell, 'B2');
  assert.equal(result.action.toCell, 'C2');
  assert.equal(result.outcome, null);

  const next = result.state;
  assert.equal(next.board[at(1, 1)], null);
  assert.equal(next.board[at(1, 2)], null);
  assert.equal(E.getSummary(next).red.alive, 1);
  assert.equal(E.getSummary(next).blue.alive, 1);
  assert.equal(next.turn, 'blue');
  assert.equal(next.ply, 1);
  assertIntegrity(next);

  // 原状态不变
  assert.equal(state.board[at(1, 1)].id, 'red-tiger');
  assert.equal(state.board[at(1, 2)].id, 'blue-tiger');
});

test('对拼后己方棋子先耗尽：对方获胜（wiped）', () => {
  // 红方只有一枚鼠；蓝方有鼠和一枚未翻开的狗。红鼠与蓝鼠对拼后，红方先无子。
  const state = rig([
    [0, 0, 'red', 'rat'],
    [0, 1, 'blue', 'rat'],
    hiddenFiller(3, 3, 'blue', 'dog')
  ]);
  const result = E.movePiece(state, at(0, 0), at(0, 1));
  assert.equal(result.ok, true);
  assert.equal(result.action.type, 'clash');
  assert.deepEqual(result.outcome, { winner: 'blue', reason: 'wiped' });
  assert.equal(result.state.status, 'finished');
  assert.equal(result.state.winner, 'blue');
  assert.equal(result.state.reason, 'wiped');
  assert.equal(E.getSummary(result.state).red.alive, 0);
  assert.equal(E.getSummary(result.state).blue.alive, 1);
  assertIntegrity(result.state);
});

test('双方最后一枚棋子对拼：双方同归于尽，判和棋（draw）', () => {
  const state = rig([
    [0, 0, 'red', 'tiger'],
    [0, 1, 'blue', 'tiger']
  ], { turn: 'red' });
  const result = E.movePiece(state, at(0, 0), at(0, 1));
  assert.equal(result.ok, true);
  assert.equal(result.action.type, 'clash');
  assert.deepEqual(result.outcome, { winner: null, reason: 'draw' });
  assert.equal(result.state.status, 'finished');
  assert.equal(result.state.winner, null);
  assert.equal(result.state.reason, 'draw');
  assert.equal(result.state.turn, 'blue');
  assert.equal(E.getSummary(result.state).red.alive, 0);
  assert.equal(E.getSummary(result.state).blue.alive, 0);
  assertIntegrity(result.state);

  // 终局后不能再操作
  assert.equal(E.movePiece(result.state, 0, 1).code, 'GAME_OVER');
  assert.equal(E.revealPiece(result.state, 5).code, 'GAME_OVER');
  assert.equal(E.surrender(result.state, 'blue').code, 'GAME_OVER');
});

test('草丛中未翻开的棋子不能被吃，只能先翻开', () => {
  const state = rig([
    [0, 0, 'red', 'lion'],
    [0, 1, 'blue', 'rat', false],
    hiddenFiller(3, 3, 'red', 'cat')
  ]);
  const result = E.movePiece(state, at(0, 0), at(0, 1));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'TARGET_HIDDEN');
  assert.equal(state.board[at(0, 1)].revealed, false);
});

test('吃光对方最后一枚棋子立即获胜（wiped）', () => {
  const state = rig([
    [0, 0, 'red', 'lion'],
    [0, 1, 'blue', 'rat']
  ]);
  const result = E.movePiece(state, at(0, 0), at(0, 1));
  assert.equal(result.ok, true);
  assert.equal(result.action.type, 'capture');
  assert.deepEqual(result.outcome, { winner: 'red', reason: 'wiped' });
  assert.equal(result.action.piece.kind, 'lion');
  assert.equal(result.action.captured.kind, 'rat');
  assert.equal(result.state.status, 'finished');
  assert.equal(result.state.winner, 'red');
  assert.equal(result.state.reason, 'wiped');
  assert.equal(result.state.ply, 1);
  assertIntegrity(result.state);

  // 结束后任何操作都被拒绝
  assert.equal(E.revealPiece(result.state, 2).code, 'GAME_OVER');
  assert.equal(E.movePiece(result.state, 0, 2).code, 'GAME_OVER');
  assert.equal(E.surrender(result.state, 'blue').code, 'GAME_OVER');
  assert.equal(E.hasAnyLegalAction(result.state, 'blue'), false);
  assert.deepEqual(E.getLegalActions(result.state, 'blue'), []);
});

test('蓝方吃光红方也会正确判蓝方获胜', () => {
  const state = rig([
    [2, 2, 'blue', 'leopard'],
    [2, 3, 'red', 'dog']
  ], { turn: 'blue' });
  const result = E.movePiece(state, at(2, 2), at(2, 3));
  assert.equal(result.ok, true);
  assert.deepEqual(result.outcome, { winner: 'blue', reason: 'wiped' });
  assert.equal(result.state.winner, 'blue');
});

test('认输：只能由当前行动方发起，对方立即获胜', () => {
  const state = rig([hiddenFiller(0, 0, 'red'), hiddenFiller(0, 1, 'blue')], { turn: 'blue' });
  assert.equal(E.surrender(state, 'red').code, 'NOT_YOUR_TURN');
  assert.equal(E.surrender(state, 'purple').code, 'INVALID_PLAYER');

  const result = E.surrender(state);
  assert.equal(result.ok, true);
  assert.deepEqual(result.outcome, { winner: 'red', reason: 'surrender' });
  assert.equal(result.action.type, 'surrender');
  assert.equal(result.action.by, 'blue');
  assert.equal(result.action.winner, 'red');
  assert.equal(result.state.status, 'finished');
  assert.equal(result.state.winner, 'red');
  assert.equal(result.state.reason, 'surrender');
  assert.equal(result.state.ply, 1);
  assert.equal(state.status, 'playing'); // 原状态不变
  assert.equal(E.surrender(result.state, 'red').code, 'GAME_OVER');
});

test('无棋可走判负：全明棋盘上对方被堵死时，行动方获胜（stalemate）', () => {
  // 红狼从 B2 走到 B1 后，蓝鼠在 A1 被红狮（A2）与红狼（B1）堵住，且没有草丛可翻。
  const state = rig([
    [0, 0, 'blue', 'rat'],
    [0, 1, 'red', 'lion'],
    [1, 1, 'red', 'wolf']
  ]);
  const result = E.movePiece(state, at(1, 1), at(1, 0));
  assert.equal(result.ok, true);
  assert.equal(result.action.type, 'move');
  assert.deepEqual(result.outcome, { winner: 'red', reason: 'stalemate' });
  assert.equal(result.state.status, 'finished');
  assert.equal(result.state.winner, 'red');
  assert.equal(result.state.reason, 'stalemate');
  assert.equal(E.getLegalMoves(result.state, at(0, 0)).length, 0);
  assertIntegrity(result.state);
});

test('无棋可走判负：翻开最后一格草丛后，对方无路可走也会结束', () => {
  // 蓝鼠被堵在 A1；唯一未翻开的是 B2 的红猫，轮到红方。
  const state = rig([
    [0, 0, 'blue', 'rat'],
    [0, 1, 'red', 'lion'],
    [1, 0, 'red', 'wolf'],
    [1, 1, 'red', 'cat', false]
  ]);
  const result = E.revealPiece(state, at(1, 1));
  assert.equal(result.ok, true);
  assert.equal(result.action.type, 'reveal');
  assert.equal(result.action.piece.owner, 'red');
  assert.deepEqual(result.outcome, { winner: 'red', reason: 'stalemate' });
  assert.equal(result.state.status, 'finished');
});

test('场上还有草丛时总能翻开，不判无棋可走', () => {
  const state = rig([
    [0, 0, 'blue', 'rat'],
    [0, 1, 'red', 'lion'],
    [1, 1, 'red', 'wolf'],
    hiddenFiller(3, 3, 'blue', 'cat')
  ]);
  const moved = E.movePiece(state, at(1, 1), at(1, 0));
  assert.equal(moved.ok, true);
  assert.equal(moved.outcome, null);
  assert.equal(moved.state.status, 'playing');
  assert.equal(moved.state.turn, 'blue');
  assert.equal(E.getLegalMoves(moved.state, at(0, 0)).length, 0);
  assert.equal(E.hasAnyLegalAction(moved.state, 'blue'), true);
  const actions = E.getLegalActions(moved.state, 'blue');
  assert.ok(actions.some((a) => a.type === 'reveal' && a.index === 15));

  // 蓝方翻开自己的猫后，游戏继续
  const revealed = E.revealPiece(moved.state, 15);
  assert.equal(revealed.outcome, null);
  assert.equal(revealed.state.status, 'playing');
  assert.equal(revealed.state.turn, 'red');
  assert.equal(revealed.state.board[15].revealed, true);
});

test('无棋可走判负有例外：最后一格翻开后对方仍有子可动', () => {
  const state = rig([
    [0, 0, 'blue', 'rat'],
    [0, 1, 'red', 'lion'],
    [1, 0, 'red', 'wolf'],
    [1, 1, 'blue', 'dog', false]
  ]);
  const result = E.revealPiece(state, at(1, 1));
  assert.equal(result.ok, true);
  assert.equal(result.outcome, null);
  assert.equal(result.state.turn, 'blue');
  assert.equal(result.state.status, 'playing');
  // 蓝狗在 B2 虽不能吃红方棋子，但可走到 C2 等空格
  assert.ok(E.getLegalMoves(result.state, at(1, 1)).includes(at(1, 2)));
});

test('getLegalActions / getLegalMoves 只给出当前方可执行的动作', () => {
  const state = rig([
    [1, 1, 'red', 'lion'],      // B2
    [1, 2, 'blue', 'wolf'],     // C2，可吃
    [2, 1, 'blue', 'elephant'], // B3，不可吃
    [1, 3, 'blue', 'dog', false] // D2，未翻开，可翻开但不可吃
  ]);
  assert.deepEqual([...E.getLegalMoves(state, at(1, 1))].sort((a, b) => a - b), [at(0, 1), at(1, 0), at(1, 2)]);
  // 对方的棋子、未翻开的棋子都不能被当前方驱动
  assert.deepEqual(E.getLegalMoves(state, at(1, 2)), []);
  assert.deepEqual(E.getLegalMoves(state, at(1, 3)), []);
  assert.deepEqual(E.getLegalMoves(state, 0), []);
  assert.deepEqual(E.getLegalMoves(state, 99), []);

  const actions = E.getLegalActions(state, 'red');
  const reveal = actions.filter((a) => a.type === 'reveal');
  const moves = actions.filter((a) => a.type === 'move');
  assert.deepEqual(reveal, [{ type: 'reveal', index: at(1, 3) }]);
  assert.deepEqual(
    moves.map((a) => ({ from: a.from, to: a.to, capture: a.capture, clash: a.clash })).sort((x, y) => x.to - y.to),
    [
      { from: at(1, 1), to: at(0, 1), capture: false, clash: false },
      { from: at(1, 1), to: at(1, 0), capture: false, clash: false },
      { from: at(1, 1), to: at(1, 2), capture: true, clash: false }
    ]
  );
  assert.equal(E.hasAnyLegalAction(state, 'red'), true);
  assert.equal(E.hasAnyLegalAction(state, 'blue'), true); // 有草丛可翻
  assert.deepEqual(E.getLegalActions({ ...state, status: 'finished', winner: 'red', reason: 'wiped' }, 'red'), []);
  assert.equal(E.hasAnyLegalAction({ ...state, turn: 'blue' }, 'purple'), false);
});

test('getSummary 只统计公开信息数量', () => {
  const state = rig([
    [0, 0, 'red', 'rat', true],
    [0, 1, 'red', 'cat', false],
    [0, 2, 'blue', 'dog', true]
  ]);
  const summary = E.getSummary(state);
  assert.deepEqual(summary.red, { alive: 2, revealed: 1, hidden: 1 });
  assert.deepEqual(summary.blue, { alive: 1, revealed: 1, hidden: 0 });
  assert.equal(summary.empty, 13);
  assert.equal(summary.hiddenTotal, 1);
  assert.equal(summary.revealedTotal, 2);
});

test('所有操作对原状态保持不可变', () => {
  const state = rig([
    [1, 1, 'red', 'lion'],
    [1, 2, 'blue', 'wolf'],
    hiddenFiller(3, 3, 'blue', 'cat')
  ]);
  const snapshot = JSON.stringify(state);

  E.revealPiece(state, at(3, 3));
  E.movePiece(state, at(1, 1), at(1, 2));
  E.movePiece(state, at(1, 1), at(0, 1));
  E.surrender(state, 'red');

  assert.equal(JSON.stringify(state), snapshot);
  assert.equal(state.ply, 0);
  assert.equal(state.status, 'playing');
});

test('随机对局压力测试：状态始终合法，终局条件自洽', () => {
  // 简单确定性伪随机，保证测试可复现。
  let seed = 20261230;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  let finishedCount = 0;
  let drawCount = 0;
  for (let game = 0; game < 60; game += 1) {
    let state = E.createGame({ rng });
    let steps = 0;

    while (state.status === 'playing' && steps < 120) {
      const who = state.turn;
      const before = state;
      const actions = E.getLegalActions(state, who);
      assert.ok(actions.length > 0);

      const result = (() => {
        // 优先吃子，其次翻开，最后随机移动，尽量让对局收敛。
        const own = [];
        for (let i = 0; i < 16; i += 1) {
          const piece = state.board[i];
          if (piece && piece.revealed && piece.owner === who) {
            for (const to of E.getLegalMoves(state, i)) {
              if (state.board[to]) own.push({ from: i, to });
            }
          }
        }
        if (own.length > 0) {
          const pick = own[Math.floor(rng() * own.length)];
          return E.movePiece(state, pick.from, pick.to);
        }
        const reveals = actions.filter((a) => a.type === 'reveal');
        if (reveals.length > 0) {
          const pick = reveals[Math.floor(rng() * reveals.length)];
          return E.revealPiece(state, pick.index);
        }
        const moves = actions.filter((a) => a.type === 'move');
        const pick = moves[Math.floor(rng() * moves.length)];
        return E.movePiece(state, pick.from, pick.to);
      })();

      assert.equal(result.ok, true, result.error);
      assert.equal(result.action.by, who);
      assert.equal(result.state.turn, E.otherPlayer(who));
      assert.equal(result.state.ply, before.ply + 1);
      assertIntegrity(result.state);

      if (result.state.status === 'finished') {
        assert.deepEqual(result.outcome, {
          winner: result.state.winner,
          reason: result.state.reason
        });
        if (result.outcome.reason === 'wiped') {
          const winner = result.outcome.winner;
          const loser = E.otherPlayer(winner);
          const summary = E.getSummary(result.state);
          assert.equal(summary[loser].alive, 0);
          assert.ok(summary[winner].alive > 0);
        }
        if (result.outcome.reason === 'stalemate') {
          assert.equal(E.hasAnyLegalAction(result.state, E.otherPlayer(result.outcome.winner)), false);
          assert.ok(E.getSummary(result.state)[E.otherPlayer(result.outcome.winner)].alive > 0);
        }
        if (result.outcome.reason === 'draw') {
          drawCount += 1;
          const summary = E.getSummary(result.state);
          assert.equal(result.outcome.winner, null);
          assert.equal(summary.red.alive, 0);
          assert.equal(summary.blue.alive, 0);
        }
      } else {
        assert.equal(result.outcome, null);
        assert.equal(E.hasAnyLegalAction(result.state, result.state.turn), true);
      }

      state = result.state;
      steps += 1;
    }

    if (state.status === 'finished') finishedCount += 1;
    assertIntegrity(state);
  }

  assert.ok(finishedCount > 0, '随机对局中应出现完整结束的对局');
  assert.ok(drawCount > 0, '随机对局中应出现双方同归于尽的和棋');
});
