/*
 * 草丛斗兽棋 · 规则引擎
 * ------------------------------------------------------------
 * 纯函数式规则核心：不依赖 DOM，可在浏览器与 Node.js 中直接运行。
 * 坐标系：4×4，行 0..3（从上到下），列 0..3（从左到右），
 * 格子 index = row * 4 + col；日志坐标写作 A1 ~ D4（列字母 + 行号）。
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.BeastChess = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SIZE = 4;
  var CELL_COUNT = SIZE * SIZE;
  var PLAYERS = Object.freeze(['red', 'blue']);
  var OWNER_LABEL = Object.freeze({ red: '红方', blue: '蓝方' });
  var COLUMN_LETTERS = 'ABCD';

  // 经典斗兽棋的八种棋子，rank 越大越强（鼠除外：鼠可吃象）。
  var SPECIES = Object.freeze([
    Object.freeze({ kind: 'rat', name: '鼠', rank: 1, emoji: '🐭' }),
    Object.freeze({ kind: 'cat', name: '猫', rank: 2, emoji: '🐱' }),
    Object.freeze({ kind: 'dog', name: '狗', rank: 3, emoji: '🐶' }),
    Object.freeze({ kind: 'wolf', name: '狼', rank: 4, emoji: '🐺' }),
    Object.freeze({ kind: 'leopard', name: '豹', rank: 5, emoji: '🐆' }),
    Object.freeze({ kind: 'tiger', name: '虎', rank: 6, emoji: '🐯' }),
    Object.freeze({ kind: 'lion', name: '狮', rank: 7, emoji: '🦁' }),
    Object.freeze({ kind: 'elephant', name: '象', rank: 8, emoji: '🐘' })
  ]);

  // 从强到弱：象 ＞ 狮 ＞ 虎 ＞ 豹 ＞ 狼 ＞ 狗 ＞ 猫 ＞ 鼠
  var STRONGEST_FIRST = Object.freeze(SPECIES.slice().sort(function (a, b) {
    return b.rank - a.rank;
  }));

  var SPECIES_BY_KIND = Object.freeze(SPECIES.reduce(function (map, sp) {
    map[sp.kind] = sp;
    return map;
  }, {}));

  var RANKS = Object.freeze(SPECIES.reduce(function (map, sp) {
    map[sp.kind] = sp.rank;
    return map;
  }, {}));

  // 预计算每个格子的上下左右邻居。
  var NEIGHBORS = Object.freeze(Array.from({ length: CELL_COUNT }, function (_, i) {
    var row = Math.floor(i / SIZE);
    var col = i % SIZE;
    var list = [];
    if (row > 0) list.push(i - SIZE);
    if (row < SIZE - 1) list.push(i + SIZE);
    if (col > 0) list.push(i - 1);
    if (col < SIZE - 1) list.push(i + 1);
    return Object.freeze(list);
  }));

  function otherPlayer(player) {
    return player === 'red' ? 'blue' : 'red';
  }

  function rowOf(index) {
    return Math.floor(index / SIZE);
  }

  function colOf(index) {
    return index % SIZE;
  }

  function indexOf(row, col) {
    return row * SIZE + col;
  }

  function isIndex(index) {
    return Number.isInteger(index) && index >= 0 && index < CELL_COUNT;
  }

  /** 坐标名：A1 ~ D4（列字母 + 从 1 开始的行号）。 */
  function cellName(index) {
    if (!isIndex(index)) return '';
    return COLUMN_LETTERS[colOf(index)] + (rowOf(index) + 1);
  }

  function neighborsOf(index) {
    return isIndex(index) ? NEIGHBORS[index] : [];
  }

  function fail(code, error) {
    return { ok: false, code: code, error: error };
  }

  function makePiece(owner, kind, revealed) {
    var species = SPECIES_BY_KIND[kind];
    if (!species || PLAYERS.indexOf(owner) === -1) {
      throw new Error('未知的棋子或阵营：' + owner + '/' + kind);
    }
    return Object.freeze({
      id: owner + '-' + kind,
      owner: owner,
      kind: kind,
      name: species.name,
      emoji: species.emoji,
      rank: species.rank,
      revealed: Boolean(revealed)
    });
  }

  /** 使用可注入的随机数生成器做 Fisher–Yates 洗牌。 */
  function shuffle(list, rng) {
    var arr = list.slice();
    for (var i = arr.length - 1; i > 0; i -= 1) {
      var raw = Number(rng());
      var n = Number.isFinite(raw) ? Math.floor(raw * (i + 1)) : 0;
      var j = Math.min(i, Math.max(0, n));
      var tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  /**
   * 开始新的一局：16 枚棋子随机分布到 4×4 棋盘，全部处于未翻开状态。
   * @param {{ rng?: Function, firstPlayer?: 'red'|'blue' }|Function} [options]
   */
  function createGame(options) {
    var rng = Math.random;
    var firstPlayer = 'red';
    if (typeof options === 'function') {
      rng = options;
    } else if (options && typeof options === 'object') {
      if (typeof options.rng === 'function') rng = options.rng;
      if (PLAYERS.indexOf(options.firstPlayer) !== -1) firstPlayer = options.firstPlayer;
    }

    var deck = [];
    PLAYERS.forEach(function (owner) {
      SPECIES.forEach(function (species) {
        deck.push(makePiece(owner, species.kind, false));
      });
    });

    return {
      board: shuffle(deck, rng),
      turn: firstPlayer,
      firstPlayer: firstPlayer,
      status: 'playing',
      winner: null,
      reason: null,
      ply: 0
    };
  }

  /**
   * 吃子判定（单方面吃掉对方）：
   * - 大兽吃小兽；
   * - 鼠吃象，象不能吃鼠；
   * - 同级不能单方面吃掉，而是触发“对拼”（见 canClash）。
   */
  function canCapture(attackerKind, defenderKind) {
    var attacker = SPECIES_BY_KIND[attackerKind];
    var defender = SPECIES_BY_KIND[defenderKind];
    if (!attacker || !defender) return false;
    if (attackerKind === defenderKind) return false;
    if (attackerKind === 'rat' && defenderKind === 'elephant') return true;
    if (attackerKind === 'elephant' && defenderKind === 'rat') return false;
    return attacker.rank > defender.rank;
  }

  /**
   * 对拼判定：同级（同种）棋子相遇时，双方同时消失。
   * 注意：同级不是“吃子”，而是同归于尽。
   */
  function canClash(attackerKind, defenderKind) {
    var attacker = SPECIES_BY_KIND[attackerKind];
    var defender = SPECIES_BY_KIND[defenderKind];
    if (!attacker || !defender) return false;
    return attacker.rank === defender.rank;
  }

  /** 解析一次攻击的结果：'capture'（吃掉并占领）、'clash'（同级对拼）或 null（不可攻击）。 */
  function resolveAttack(attackerKind, defenderKind) {
    if (canCapture(attackerKind, defenderKind)) return 'capture';
    if (canClash(attackerKind, defenderKind)) return 'clash';
    return null;
  }

  /** 统计双方剩余、已翻开、未翻开的棋子数（只暴露公开数量）。 */
  function getSummary(state) {
    var summary = {
      red: { alive: 0, revealed: 0, hidden: 0 },
      blue: { alive: 0, revealed: 0, hidden: 0 },
      empty: 0,
      hiddenTotal: 0,
      revealedTotal: 0
    };
    state.board.forEach(function (piece) {
      if (!piece) {
        summary.empty += 1;
        return;
      }
      var bucket = summary[piece.owner];
      bucket.alive += 1;
      if (piece.revealed) {
        bucket.revealed += 1;
        summary.revealedTotal += 1;
      } else {
        bucket.hidden += 1;
        summary.hiddenTotal += 1;
      }
    });
    return summary;
  }

  // 不考虑当前轮到谁，计算某枚已翻开己方棋子的可走位置。
  function computeMovesFor(state, from) {
    var piece = state.board[from];
    if (!piece || !piece.revealed) return [];
    var moves = [];
    var around = NEIGHBORS[from];
    for (var i = 0; i < around.length; i += 1) {
      var to = around[i];
      var target = state.board[to];
      if (!target) {
        moves.push(to);
      } else if (
        target.revealed &&
        target.owner !== piece.owner &&
        (canCapture(piece.kind, target.kind) || canClash(piece.kind, target.kind))
      ) {
        moves.push(to);
      }
    }
    return moves;
  }

  /** 当前行动方已翻开棋子的合法移动/吃子目标。 */
  function getLegalMoves(state, from) {
    if (!state || state.status !== 'playing' || !isIndex(from)) return [];
    var piece = state.board[from];
    if (!piece || !piece.revealed || piece.owner !== state.turn) return [];
    return computeMovesFor(state, from);
  }

  /**
   * 列出某一方的全部合法行动：
   * - 翻开任意一格未翻开的草丛；
   * - 移动/吃子：己方已翻开棋子的每个合法目标。
   */
  function getLegalActions(state, player) {
    if (!state || state.status !== 'playing') return [];
    var who = player || state.turn;
    if (PLAYERS.indexOf(who) === -1) return [];
    var actions = [];
    state.board.forEach(function (piece, index) {
      if (piece && !piece.revealed) actions.push({ type: 'reveal', index: index });
    });
    state.board.forEach(function (piece, index) {
      if (!piece || !piece.revealed || piece.owner !== who) return;
      computeMovesFor(state, index).forEach(function (to) {
        var target = state.board[to];
        actions.push({
          type: 'move',
          from: index,
          to: to,
          capture: Boolean(target),
          clash: Boolean(target && canClash(piece.kind, target.kind))
        });
      });
    });
    return actions;
  }

  /** 是否还有任何合法行动（有未翻开的草丛就一定可以翻开）。 */
  function hasAnyLegalAction(state, player) {
    if (!state || state.status !== 'playing') return false;
    var who = player || state.turn;
    if (PLAYERS.indexOf(who) === -1) return false;
    for (var i = 0; i < state.board.length; i += 1) {
      if (state.board[i] && !state.board[i].revealed) return true;
    }
    for (var j = 0; j < state.board.length; j += 1) {
      var piece = state.board[j];
      if (piece && piece.revealed && piece.owner === who && computeMovesFor(state, j).length > 0) {
        return true;
      }
    }
    return false;
  }

  function finish(state, winner, reason) {
    state.status = 'finished';
    state.winner = winner;
    state.reason = reason;
  }

  function countAlive(board, player) {
    var count = 0;
    for (var i = 0; i < board.length; i += 1) {
      if (board[i] && board[i].owner === player) count += 1;
    }
    return count;
  }

  /**
   * 行动结算：轮到对方；并检查棋子是否全灭、是否无棋可走。
   * - 对方全灭而己方仍有棋子：行动方获胜；
   * - 己方全灭而对方仍有棋子（同级对拼后己方先耗尽）：对方获胜；
   * - 双方同时全灭（最后一枚棋子与对方最后一枚棋子对拼）：和棋；
   * - 双方都还有棋子，但对方无任何合法行动（且无草丛可翻）：行动方获胜。
   * 注意：任意一方行动后，棋盘上只要还有草丛，对方就总有“翻开”可做。
   */
  function settleTurn(next, actor) {
    var opponent = otherPlayer(actor);
    next.turn = opponent;
    var actorAlive = countAlive(next.board, actor);
    var opponentAlive = countAlive(next.board, opponent);

    if (actorAlive === 0 && opponentAlive === 0) {
      finish(next, null, 'draw');
    } else if (opponentAlive === 0) {
      finish(next, actor, 'wiped');
    } else if (actorAlive === 0) {
      finish(next, opponent, 'wiped');
    } else if (!hasAnyLegalAction(next, opponent)) {
      finish(next, actor, 'stalemate');
    }
    if (next.status === 'finished') {
      return { winner: next.winner, reason: next.reason };
    }
    return null;
  }

  /**
   * 翻开一格草丛。可以是己方棋子，也可以是对方棋子；消耗本回合行动。
   */
  function revealPiece(state, index) {
    if (!state || state.status !== 'playing') return fail('GAME_OVER', '对局已经结束');
    if (!isIndex(index)) return fail('INVALID_INDEX', '没有这个格子');
    var piece = state.board[index];
    if (!piece) return fail('NO_PIECE', '这个格子里没有棋子');
    if (piece.revealed) return fail('ALREADY_REVEALED', '这枚棋子已经翻开了');

    var by = state.turn;
    var board = state.board.slice();
    board[index] = makePiece(piece.owner, piece.kind, true);

    var next = {
      board: board,
      turn: state.turn,
      firstPlayer: state.firstPlayer,
      status: state.status,
      winner: state.winner,
      reason: state.reason,
      ply: state.ply + 1
    };
    var outcome = settleTurn(next, by);
    var action = {
      type: 'reveal',
      by: by,
      index: index,
      cell: cellName(index),
      piece: board[index]
    };
    return { ok: true, state: next, action: action, outcome: outcome };
  }

  /**
   * 移动、吃子或对拼：把己方一枚已翻开的棋子移到上下左右相邻格。
   * - 目标为空：普通移动；
   * - 目标为已翻开的更小敌子（或鼠对象）：吃掉对方棋子并占领该格；
   * - 目标为已翻开的同级敌子：双方棋子同时消失（对拼），目标格变为空格；
   * - 未翻开的草丛、己方棋子、更大的敌子（象对鼠除外）：不可作为目标。
   */
  function movePiece(state, from, to) {
    if (!state || state.status !== 'playing') return fail('GAME_OVER', '对局已经结束');
    if (!isIndex(from) || !isIndex(to)) return fail('INVALID_INDEX', '没有这个格子');
    if (from === to) return fail('SAME_CELL', '起点和终点不能是同一个格子');

    var piece = state.board[from];
    if (!piece) return fail('NO_PIECE', '起点没有棋子');
    if (piece.owner !== state.turn) {
      return fail('NOT_YOUR_PIECE', '现在轮到' + OWNER_LABEL[state.turn] + '行动');
    }
    if (!piece.revealed) {
      return fail('NOT_REVEALED', '草丛中的棋子要先翻开才能移动');
    }
    if (NEIGHBORS[from].indexOf(to) === -1) {
      return fail('NOT_ADJACENT', '棋子只能上下左右移动一格');
    }

    var target = state.board[to];
    if (target && !target.revealed) {
      return fail('TARGET_HIDDEN', '不能攻击草丛中未翻开的棋子');
    }
    if (target && target.owner === piece.owner) {
      return fail('TARGET_OWN', '不能走到己方棋子所在的格子');
    }

    var attackResult = target ? resolveAttack(piece.kind, target.kind) : null;
    if (target && !attackResult) {
      var error;
      if (piece.kind === 'elephant' && target.kind === 'rat') {
        error = '象吃不了鼠——鼠克象，也不能对拼';
      } else {
        error = piece.name + '比' + target.name + '小，不能吃也不能对拼';
      }
      return fail('CANNOT_CAPTURE', error);
    }

    var by = state.turn;
    var board = state.board.slice();
    board[from] = null;
    if (attackResult === 'clash') {
      // 同级对拼：两枚棋子同时消失，目标格留空。
      board[to] = null;
    } else {
      board[to] = piece;
    }

    var next = {
      board: board,
      turn: state.turn,
      firstPlayer: state.firstPlayer,
      status: state.status,
      winner: state.winner,
      reason: state.reason,
      ply: state.ply + 1
    };
    var outcome = settleTurn(next, by);
    var actionType = !target ? 'move' : (attackResult === 'clash' ? 'clash' : 'capture');
    var action = {
      type: actionType,
      by: by,
      from: from,
      to: to,
      fromCell: cellName(from),
      toCell: cellName(to),
      piece: piece,
      clash: attackResult === 'clash'
    };
    if (target) action.captured = target;
    return { ok: true, state: next, action: action, outcome: outcome };
  }

  /** 当前行动方认输，对方立即获胜。 */
  function surrender(state, player) {
    if (!state || state.status !== 'playing') return fail('GAME_OVER', '对局已经结束');
    var by = player || state.turn;
    if (PLAYERS.indexOf(by) === -1) return fail('INVALID_PLAYER', '未知的阵营');
    if (by !== state.turn) return fail('NOT_YOUR_TURN', '只能由当前行动方认输');

    var winner = otherPlayer(by);
    var next = {
      board: state.board.slice(),
      turn: winner,
      firstPlayer: state.firstPlayer,
      status: 'finished',
      winner: winner,
      reason: 'surrender',
      ply: state.ply + 1
    };
    var outcome = { winner: winner, reason: 'surrender' };
    var action = { type: 'surrender', by: by, winner: winner };
    return { ok: true, state: next, action: action, outcome: outcome };
  }

  return {
    SIZE: SIZE,
    CELL_COUNT: CELL_COUNT,
    PLAYERS: PLAYERS,
    OWNER_LABEL: OWNER_LABEL,
    SPECIES: SPECIES,
    STRONGEST_FIRST: STRONGEST_FIRST,
    SPECIES_BY_KIND: SPECIES_BY_KIND,
    RANKS: RANKS,
    otherPlayer: otherPlayer,
    rowOf: rowOf,
    colOf: colOf,
    indexOf: indexOf,
    cellName: cellName,
    neighborsOf: neighborsOf,
    canCapture: canCapture,
    canClash: canClash,
    resolveAttack: resolveAttack,
    makePiece: makePiece,
    createGame: createGame,
    getSummary: getSummary,
    getLegalMoves: getLegalMoves,
    getLegalActions: getLegalActions,
    hasAnyLegalAction: hasAnyLegalAction,
    revealPiece: revealPiece,
    movePiece: movePiece,
    surrender: surrender
  };
});
