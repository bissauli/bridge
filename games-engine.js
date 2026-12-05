/* Rules and AI for the minigames. Loaded three ways: page script (rules), Web Worker (AI) and Node (tests).
   In every game, side 1 is the player (moves first) and side -1 is Monika. */
(function (root) {
  "use strict";

  const MATE = 100000;
  const TIMEOUT = {};
  const now = () => Date.now();

  function shuffle(list) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  }

  /* Iterative deepening at the root. scoreMove(move, depth, alpha, tick) returns the move's value for the side to move.
     With noise > 0 every root move gets an exact score, so a weaker move can be picked on purpose. */
  function deepen(rootMoves, scoreMove, { timeMs = 1000, maxDepth = 32, noise = 0 } = {}) {
    const moves = shuffle(rootMoves.slice());
    const deadline = now() + timeMs;
    let nodes = 0;
    const tick = () => {
      if ((++nodes & 511) === 0 && now() > deadline) throw TIMEOUT;
    };
    let best = moves[0] === undefined ? null : moves[0];
    let score = 0;
    let depth = 0;
    let results = [];
    try {
      for (let d = 1; d <= maxDepth && moves.length > 1; d++) {
        let alpha = -Infinity;
        let top = moves[0];
        const round = [];
        for (const m of moves) {
          const v = scoreMove(m, d, noise ? -Infinity : alpha, tick);
          round.push({ m, v });
          if (v > alpha) {
            alpha = v;
            top = m;
          }
        }
        best = top;
        score = alpha;
        depth = d;
        results = round;
        moves.splice(moves.indexOf(top), 1);
        moves.unshift(top);
        if (Math.abs(alpha) > MATE - 200) break;
      }
    } catch (err) {
      if (err !== TIMEOUT) throw err;
    }
    if (noise && results.length) {
      let top = -Infinity;
      for (const { m, v } of results) {
        const noisy = v + (Math.random() - 0.5) * noise;
        if (noisy > top) {
          top = noisy;
          best = m;
        }
      }
    }
    return { move: best, score, depth, nodes };
  }

  /* ───────────── Chess (0x88 board, row 0 = rank 8) ───────────── */
  const P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6;
  const FILES = "abcdefgh";
  const LETTER = " PNBRQK";
  const FEN_PIECE = { p: P, n: N, b: B, r: R, q: Q, k: K };
  const KNIGHT = [-33, -31, -18, -14, 14, 18, 31, 33];
  const KING = [-17, -16, -15, -1, 1, 15, 16, 17];
  const DIAG = [-17, -15, 15, 17];
  const ORTHO = [-16, -1, 1, 16];
  const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const CASTLE_CLEAR = { 116: 3, 119: 1, 112: 2, 4: 12, 7: 4, 0: 8 };
  const SQUARES = [];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) SQUARES.push(r * 16 + c);

  const onBoard = (sq) => (sq & 0x88) === 0;
  const squareName = (sq) => FILES[sq & 15] + (8 - (sq >> 4));

  function fromFEN(fen) {
    const [rows, turn, castle = "-", ep = "-", half = "0", full = "1"] = fen.split(" ");
    const board = new Int8Array(128);
    const kings = [0, 0];
    rows.split("/").forEach((row, r) => {
      let c = 0;
      for (const ch of row) {
        if (ch >= "1" && ch <= "8") {
          c += Number(ch);
          continue;
        }
        const type = FEN_PIECE[ch.toLowerCase()];
        const white = ch === ch.toUpperCase();
        board[r * 16 + c] = white ? type : -type;
        if (type === K) kings[white ? 0 : 1] = r * 16 + c;
        c++;
      }
    });
    const castling = (castle.includes("K") ? 1 : 0) | (castle.includes("Q") ? 2 : 0) | (castle.includes("k") ? 4 : 0) | (castle.includes("q") ? 8 : 0);
    const state = {
      board,
      turn: turn === "b" ? -1 : 1,
      castling,
      ep: ep === "-" ? -1 : (8 - Number(ep[1])) * 16 + FILES.indexOf(ep[0]),
      half: Number(half),
      full: Number(full),
      kings,
      keys: [],
    };
    state.keys.push(positionKey(state));
    return state;
  }

  const cloneChess = (s) => ({ board: s.board.slice(), turn: s.turn, castling: s.castling, ep: s.ep, half: s.half, full: s.full, kings: s.kings.slice(), keys: s.keys.slice() });

  function attacked(s, sq, by) {
    const b = s.board;
    const behind = by === 1 ? 16 : -16;
    for (const f of [-1, 1]) {
      const from = sq + behind + f;
      if (onBoard(from) && b[from] === by * P) return true;
    }
    for (const o of KNIGHT) if (onBoard(sq + o) && b[sq + o] === by * N) return true;
    for (const o of KING) if (onBoard(sq + o) && b[sq + o] === by * K) return true;
    for (const [dirs, slider] of [[DIAG, B], [ORTHO, R]]) {
      for (const o of dirs) {
        for (let from = sq + o; onBoard(from); from += o) {
          const p = b[from];
          if (!p) continue;
          if (p === by * slider || p === by * Q) return true;
          break;
        }
      }
    }
    return false;
  }

  const inCheck = (s, color) => attacked(s, s.kings[color === 1 ? 0 : 1], -color);

  function pseudo(s, tacticalOnly) {
    const out = [];
    const b = s.board;
    const us = s.turn;
    const add = (from, to, flag = 0, promo = 0) => out.push({ from, to, piece: Math.abs(b[from]), captured: flag === 2 ? P : Math.abs(b[to]), flag, promo });
    for (const sq of SQUARES) {
      if (b[sq] * us <= 0) continue;
      const type = b[sq] * us;
      if (type === P) {
        const dir = us === 1 ? -16 : 16;
        const lastRow = us === 1 ? 0 : 7;
        const push = (to) => {
          if (to >> 4 === lastRow) for (const promo of [Q, R, B, N]) add(sq, to, 0, promo);
          else add(sq, to);
        };
        const one = sq + dir;
        if (onBoard(one) && !b[one]) {
          if (!tacticalOnly || one >> 4 === lastRow) push(one);
          if (!tacticalOnly && sq >> 4 === (us === 1 ? 6 : 1) && !b[one + dir]) add(sq, one + dir, 1);
        }
        for (const f of [-1, 1]) {
          const to = sq + dir + f;
          if (!onBoard(to)) continue;
          if (b[to] * us < 0) push(to);
          else if (to === s.ep) add(sq, to, 2);
        }
      } else if (type === N || type === K) {
        for (const o of type === N ? KNIGHT : KING) {
          const to = sq + o;
          if (!onBoard(to) || b[to] * us > 0 || (tacticalOnly && !b[to])) continue;
          add(sq, to);
        }
        if (type === K && !tacticalOnly) castles(s, sq, out);
      } else {
        for (const o of type === B ? DIAG : type === R ? ORTHO : KING) {
          for (let to = sq + o; onBoard(to); to += o) {
            const target = b[to];
            if (target * us > 0) break;
            if (!tacticalOnly || target) add(sq, to);
            if (target) break;
          }
        }
      }
    }
    return out;
  }

  function castles(s, sq, out) {
    const us = s.turn;
    const home = us === 1 ? 116 : 4;
    if (sq !== home || attacked(s, home, -us)) return;
    const b = s.board;
    const [kingSide, queenSide] = us === 1 ? [1, 2] : [4, 8];
    if (s.castling & kingSide && b[home + 3] === us * R && !b[home + 1] && !b[home + 2] && !attacked(s, home + 1, -us)) {
      out.push({ from: home, to: home + 2, piece: K, captured: 0, flag: 3, promo: 0 });
    }
    if (s.castling & queenSide && b[home - 4] === us * R && !b[home - 1] && !b[home - 2] && !b[home - 3] && !attacked(s, home - 1, -us)) {
      out.push({ from: home, to: home - 2, piece: K, captured: 0, flag: 4, promo: 0 });
    }
  }

  function make(s, m) {
    const b = s.board;
    const us = s.turn;
    const capSq = m.flag === 2 ? m.to + (us === 1 ? 16 : -16) : m.to;
    const undo = { castling: s.castling, ep: s.ep, half: s.half, capSq, captured: b[capSq] };
    const moving = b[m.from];
    b[capSq] = 0;
    b[m.from] = 0;
    b[m.to] = m.promo ? us * m.promo : moving;
    if (m.flag === 3) {
      b[m.to - 1] = b[m.to + 1];
      b[m.to + 1] = 0;
    } else if (m.flag === 4) {
      b[m.to + 1] = b[m.to - 2];
      b[m.to - 2] = 0;
    }
    if (m.piece === K) s.kings[us === 1 ? 0 : 1] = m.to;
    s.castling &= ~((CASTLE_CLEAR[m.from] || 0) | (CASTLE_CLEAR[m.to] || 0));
    s.ep = m.flag === 1 ? (m.from + m.to) >> 1 : -1;
    s.half = m.piece === P || undo.captured ? 0 : s.half + 1;
    if (us === -1) s.full++;
    s.turn = -us;
    return undo;
  }

  function unmake(s, m, undo) {
    s.turn = -s.turn;
    const us = s.turn;
    const b = s.board;
    if (us === -1) s.full--;
    b[m.from] = m.promo ? us * P : b[m.to];
    b[m.to] = 0;
    b[undo.capSq] = undo.captured;
    if (m.flag === 3) {
      b[m.to + 1] = b[m.to - 1];
      b[m.to - 1] = 0;
    } else if (m.flag === 4) {
      b[m.to - 2] = b[m.to + 1];
      b[m.to + 1] = 0;
    }
    if (m.piece === K) s.kings[us === 1 ? 0 : 1] = m.from;
    s.castling = undo.castling;
    s.ep = undo.ep;
    s.half = undo.half;
  }

  function legalChess(s) {
    const us = s.turn;
    return pseudo(s).filter((m) => {
      const undo = make(s, m);
      const ok = !inCheck(s, us);
      unmake(s, m, undo);
      return ok;
    });
  }

  // En passant only counts for repetition when the capture is actually legal
  function positionKey(s) {
    let key = "";
    for (const sq of SQUARES) key += String.fromCharCode(78 + s.board[sq]);
    key += `${s.turn},${s.castling}`;
    if (s.ep >= 0 && legalChess(s).some((m) => m.flag === 2)) key += `,${s.ep}`;
    return key;
  }

  function playChess(s, m) {
    const next = cloneChess(s);
    make(next, m);
    if (next.half === 0) next.keys = [];
    next.keys.push(positionKey(next));
    return next;
  }

  function insufficientMaterial(s) {
    const minors = [];
    for (const sq of SQUARES) {
      const type = Math.abs(s.board[sq]);
      if (!type || type === K) continue;
      if (type !== N && type !== B) return false;
      minors.push({ type, shade: ((sq >> 4) + (sq & 15)) & 1 });
    }
    return minors.length <= 1 || minors.every((x) => x.type === B && x.shade === minors[0].shade);
  }

  function statusChess(s) {
    const check = inCheck(s, s.turn);
    const end = (reason, winner = 0) => ({ over: true, reason, winner, check });
    if (!legalChess(s).length) return check ? end("checkmate", -s.turn) : end("stalemate");
    if (s.half >= 100) return end("fifty-move rule");
    if (insufficientMaterial(s)) return end("insufficient material");
    const last = s.keys[s.keys.length - 1];
    if (s.keys.filter((k) => k === last).length >= 3) return end("threefold repetition");
    return { over: false, reason: null, winner: 0, check };
  }

  function san(s, m) {
    let out;
    if (m.flag === 3) out = "O-O";
    else if (m.flag === 4) out = "O-O-O";
    else if (m.piece === P) {
      out = (m.captured ? `${FILES[m.from & 15]}x` : "") + squareName(m.to) + (m.promo ? `=${LETTER[m.promo]}` : "");
    } else {
      const twins = legalChess(s).filter((o) => o.piece === m.piece && o.to === m.to && o.from !== m.from);
      let which = "";
      if (twins.length) {
        if (!twins.some((o) => (o.from & 15) === (m.from & 15))) which = FILES[m.from & 15];
        else if (!twins.some((o) => o.from >> 4 === m.from >> 4)) which = String(8 - (m.from >> 4));
        else which = squareName(m.from);
      }
      out = LETTER[m.piece] + which + (m.captured ? "x" : "") + squareName(m.to);
    }
    const after = cloneChess(s);
    make(after, m);
    if (inCheck(after, after.turn)) out += legalChess(after).length ? "+" : "#";
    return out;
  }

  function perft(s, depth) {
    if (!depth) return 1;
    let count = 0;
    const us = s.turn;
    for (const m of pseudo(s)) {
      const undo = make(s, m);
      if (!inCheck(s, us)) count += perft(s, depth - 1);
      unmake(s, m, undo);
    }
    return count;
  }

  // Piece-square tables (simplified evaluation function), seen from White with rank 8 first
  const table = (text) => text.split(",").map(Number);
  const VALUE = [0, 100, 320, 330, 500, 900, 0];
  const PST = [
    null,
    table("0,0,0,0,0,0,0,0,50,50,50,50,50,50,50,50,10,10,20,30,30,20,10,10,5,5,10,25,25,10,5,5,0,0,0,20,20,0,0,0,5,-5,-10,0,0,-10,-5,5,5,10,10,-20,-20,10,10,5,0,0,0,0,0,0,0,0"),
    table("-50,-40,-30,-30,-30,-30,-40,-50,-40,-20,0,0,0,0,-20,-40,-30,0,10,15,15,10,0,-30,-30,5,15,20,20,15,5,-30,-30,0,15,20,20,15,0,-30,-30,5,10,15,15,10,5,-30,-40,-20,0,5,5,0,-20,-40,-50,-40,-30,-30,-30,-30,-40,-50"),
    table("-20,-10,-10,-10,-10,-10,-10,-20,-10,0,0,0,0,0,0,-10,-10,0,5,10,10,5,0,-10,-10,5,5,10,10,5,5,-10,-10,0,10,10,10,10,0,-10,-10,10,10,10,10,10,10,-10,-10,5,0,0,0,0,5,-10,-20,-10,-10,-10,-10,-10,-10,-20"),
    table("0,0,0,0,0,0,0,0,5,10,10,10,10,10,10,5,-5,0,0,0,0,0,0,-5,-5,0,0,0,0,0,0,-5,-5,0,0,0,0,0,0,-5,-5,0,0,0,0,0,0,-5,-5,0,0,0,0,0,0,-5,0,0,0,5,5,0,0,0"),
    table("-20,-10,-10,-5,-5,-10,-10,-20,-10,0,0,0,0,0,0,-10,-10,0,5,5,5,5,0,-10,-5,0,5,5,5,5,0,-5,0,0,5,5,5,5,0,-5,-10,5,5,5,5,5,0,-10,-10,0,5,0,0,0,0,-10,-20,-10,-10,-5,-5,-10,-10,-20"),
    table("-30,-40,-40,-50,-50,-40,-40,-30,-30,-40,-40,-50,-50,-40,-40,-30,-30,-40,-40,-50,-50,-40,-40,-30,-30,-40,-40,-50,-50,-40,-40,-30,-20,-30,-30,-40,-40,-30,-30,-20,-10,-20,-20,-20,-20,-20,-20,-10,20,20,0,0,0,0,20,20,20,30,10,0,0,10,30,20"),
  ];
  const KING_END = table("-50,-40,-30,-20,-20,-30,-40,-50,-30,-20,-10,0,0,-10,-20,-30,-30,-10,20,30,30,20,-10,-30,-30,-10,30,40,40,30,-10,-30,-30,-10,30,40,40,30,-10,-30,-30,-10,20,30,30,20,-10,-30,-30,-30,0,0,0,0,-30,-30,-50,-30,-30,-30,-30,-30,-30,-50");

  function evaluateChess(s) {
    let score = 0;
    let pieces = 0;
    for (const sq of SQUARES) {
      const p = s.board[sq];
      const type = Math.abs(p);
      if (!type || type === K) continue;
      if (type !== P) pieces += VALUE[type];
      const row = p > 0 ? sq >> 4 : 7 - (sq >> 4);
      score += Math.sign(p) * (VALUE[type] + PST[type][row * 8 + (sq & 15)]);
    }
    const endgame = pieces <= 2600;
    const kingTable = endgame ? KING_END : PST[K];
    const [wk, bk] = s.kings;
    score += kingTable[(wk >> 4) * 8 + (wk & 15)] - kingTable[(7 - (bk >> 4)) * 8 + (bk & 15)];
    if (endgame && Math.abs(score) >= 400) {
      // Winning endgame: drive the other king to the edge and bring ours close
      const loser = score > 0 ? bk : wk;
      const centre = Math.abs((loser >> 4) - 3.5) + Math.abs((loser & 15) - 3.5);
      const apart = Math.abs((wk >> 4) - (bk >> 4)) + Math.abs((wk & 15) - (bk & 15));
      score += Math.sign(score) * (centre * 10 + (14 - apart) * 4);
    }
    return score * s.turn;
  }

  const sameMove = (a, b) => a && b && a.from === b.from && a.to === b.to && a.promo === b.promo;

  function orderChess(moves, killers) {
    const rank = (m) => {
      if (m.captured || m.promo) return 10000 + VALUE[m.captured] * 10 + VALUE[m.promo] - VALUE[m.piece] / 10;
      return killers && killers.some((k) => sameMove(k, m)) ? 9000 : 0;
    };
    return moves.sort((a, b) => rank(b) - rank(a));
  }

  function bestChess(state, options = {}) {
    const s = cloneChess(state);
    const killers = [];
    const rootMoves = legalChess(s);
    if (!rootMoves.length) return { move: null, score: 0, depth: 0, nodes: 0 };

    function quiet(alpha, beta, ply, tick) {
      tick();
      const stand = evaluateChess(s);
      if (stand >= beta || ply > 24) return stand;
      if (stand > alpha) alpha = stand;
      const us = s.turn;
      for (const m of orderChess(pseudo(s, true))) {
        const undo = make(s, m);
        if (inCheck(s, us)) {
          unmake(s, m, undo);
          continue;
        }
        const v = -quiet(-beta, -alpha, ply + 1, tick);
        unmake(s, m, undo);
        if (v >= beta) return v;
        if (v > alpha) alpha = v;
      }
      return alpha;
    }

    function negamax(depth, alpha, beta, ply, tick) {
      tick();
      const us = s.turn;
      const check = inCheck(s, us);
      if (check && ply < 24) depth++;
      if (depth <= 0) return quiet(alpha, beta, ply, tick);
      let any = false;
      let best = -Infinity;
      for (const m of orderChess(pseudo(s), killers[ply])) {
        const undo = make(s, m);
        if (inCheck(s, us)) {
          unmake(s, m, undo);
          continue;
        }
        any = true;
        const v = s.half >= 100 ? 0 : -negamax(depth - 1, -beta, -alpha, ply + 1, tick);
        unmake(s, m, undo);
        if (v > best) best = v;
        if (v > alpha) alpha = v;
        if (alpha >= beta) {
          if (!m.captured) killers[ply] = [m, ...(killers[ply] || [])].slice(0, 2);
          break;
        }
      }
      if (!any) return check ? -MATE + ply : 0;
      return best;
    }

    // A move that would allow threefold repetition counts as a draw
    const repeats = new Set(
      rootMoves.filter((m) => {
        const undo = make(s, m);
        const key = positionKey(s);
        unmake(s, m, undo);
        return state.keys.filter((k) => k === key).length >= 2;
      })
    );

    return deepen(
      rootMoves,
      (m, depth, alpha, tick) => {
        const undo = make(s, m);
        const v = repeats.has(m) ? 0 : -negamax(depth - 1, -Infinity, -alpha, 1, tick);
        unmake(s, m, undo);
        return v;
      },
      options
    );
  }

  /* ───────────── Checkers (8×8, jumps are mandatory) ───────────── */
  function createCheckers() {
    const board = new Array(64).fill(0);
    for (let i = 0; i < 64; i++) {
      const r = i >> 3;
      if ((r + (i & 7)) % 2 !== 1) continue;
      if (r < 3) board[i] = -1;
      if (r > 4) board[i] = 1;
    }
    return { board, turn: 1, quiet: 0, keys: [] };
  }

  // Every move is complete: a jump chain is one move with all its landing squares in `path`
  function movesCheckers(s) {
    const jumps = [];
    const steps = [];
    for (let from = 0; from < 64; from++) {
      const v = s.board[from];
      if (v * s.turn <= 0) continue;
      const king = Math.abs(v) === 2;
      const rows = king ? [-1, 1] : [v > 0 ? -1 : 1];
      const lastRow = v > 0 ? 0 : 7;
      const board = s.board.slice();
      board[from] = 0;
      const walk = (at, path, captures) => {
        let extended = false;
        for (const dr of rows) {
          for (const dc of [-1, 1]) {
            const r = (at >> 3) + 2 * dr;
            const c = (at & 7) + 2 * dc;
            if (r < 0 || r > 7 || c < 0 || c > 7) continue;
            const to = r * 8 + c;
            const mid = (at + to) / 2;
            if (board[mid] * s.turn >= 0 || board[to]) continue;
            extended = true;
            const taken = board[mid];
            board[mid] = 0;
            if (!king && r === lastRow) jumps.push({ from, path: [...path, to], captures: [...captures, mid] });
            else walk(to, [...path, to], [...captures, mid]);
            board[mid] = taken;
          }
        }
        if (!extended && path.length) jumps.push({ from, path, captures });
      };
      walk(from, [], []);
      if (jumps.length) continue;
      for (const dr of rows) {
        for (const dc of [-1, 1]) {
          const r = (from >> 3) + dr;
          const c = (from & 7) + dc;
          if (r >= 0 && r < 8 && c >= 0 && c < 8 && !s.board[r * 8 + c]) steps.push({ from, path: [r * 8 + c], captures: [] });
        }
      }
    }
    return jumps.length ? jumps : steps;
  }

  function stepCheckers(s, m) {
    const board = s.board.slice();
    let v = board[m.from];
    const man = Math.abs(v) === 1;
    board[m.from] = 0;
    for (const c of m.captures) board[c] = 0;
    const to = m.path[m.path.length - 1];
    if (man && to >> 3 === (v > 0 ? 0 : 7)) v *= 2;
    board[to] = v;
    return { board, turn: -s.turn, quiet: m.captures.length || man ? 0 : s.quiet + 1, keys: s.keys };
  }

  function playCheckers(s, m) {
    const next = stepCheckers(s, m);
    next.keys = next.quiet ? s.keys.slice() : [];
    next.keys.push(next.board.join("") + next.turn);
    return next;
  }

  function statusCheckers(s) {
    const end = (reason, winner = 0) => ({ over: true, reason, winner });
    if (!movesCheckers(s).length) return end("no moves left", -s.turn);
    if (s.quiet >= 80) return end("40 moves without progress");
    const last = s.keys[s.keys.length - 1];
    if (last && s.keys.filter((k) => k === last).length >= 3) return end("threefold repetition");
    return { over: false, reason: null, winner: 0 };
  }

  function evaluateCheckers(s) {
    let score = 0;
    let total = 0;
    for (let i = 0; i < 64; i++) {
      const v = s.board[i];
      if (!v) continue;
      total++;
      const r = i >> 3;
      const c = i & 7;
      let worth;
      if (Math.abs(v) === 1) {
        const advanced = v > 0 ? 7 - r : r;
        worth = 100 + advanced * 5 + (advanced === 0 ? 14 : 0);
      } else {
        worth = 175 + (7 - Math.abs(3.5 - r) - Math.abs(3.5 - c)) * 5;
      }
      if (c === 0 || c === 7) worth += 4;
      score += Math.sign(v) * worth;
    }
    // Ahead on the board: trading pieces helps
    if (Math.abs(score) > 60) score += Math.sign(score) * (24 - total) * 4;
    return score * s.turn;
  }

  function bestCheckers(state, options = {}) {
    function negamax(s, depth, alpha, beta, ply, tick) {
      tick();
      const moves = movesCheckers(s);
      if (!moves.length) return -MATE + ply;
      if (s.quiet >= 80) return 0;
      if ((depth <= 0 && !moves[0].captures.length) || ply > 40) return evaluateCheckers(s);
      let best = -Infinity;
      for (const m of moves) {
        const v = -negamax(stepCheckers(s, m), depth - 1, -beta, -alpha, ply + 1, tick);
        if (v > best) best = v;
        if (v > alpha) alpha = v;
        if (alpha >= beta) break;
      }
      return best;
    }
    return deepen(movesCheckers(state), (m, depth, alpha, tick) => -negamax(stepCheckers(state, m), depth - 1, -Infinity, -alpha, 1, tick), options);
  }

  /* ───────────── Connect 4 (7 columns × 6 rows, row 0 on top) ───────────── */
  const COLUMN_ORDER = [3, 2, 4, 1, 5, 0, 6];
  const DIRECTIONS = [[0, 1], [1, 0], [1, 1], [1, -1]];
  const WINDOWS = [];
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 7; c++) {
      for (const [dr, dc] of DIRECTIONS) {
        const er = r + 3 * dr;
        const ec = c + 3 * dc;
        if (er < 6 && ec >= 0 && ec < 7) WINDOWS.push([0, 1, 2, 3].map((k) => (r + k * dr) * 7 + c + k * dc));
      }
    }
  }

  const createConnect4 = () => ({ board: new Array(42).fill(0), turn: 1, last: -1 });
  const movesConnect4 = (s) => COLUMN_ORDER.filter((c) => !s.board[c]);

  function landing(board, col) {
    for (let r = 5; r >= 0; r--) if (!board[r * 7 + col]) return r * 7 + col;
    return -1;
  }

  // The winning cells through square i, or null
  function lineAt(board, i) {
    const side = board[i];
    if (!side) return null;
    for (const [dr, dc] of DIRECTIONS) {
      const cells = [i];
      for (const sign of [1, -1]) {
        let r = Math.floor(i / 7) + dr * sign;
        let c = (i % 7) + dc * sign;
        while (r >= 0 && r < 6 && c >= 0 && c < 7 && board[r * 7 + c] === side) {
          cells.push(r * 7 + c);
          r += dr * sign;
          c += dc * sign;
        }
      }
      if (cells.length >= 4) return cells;
    }
    return null;
  }

  function playConnect4(s, col) {
    const board = s.board.slice();
    const i = landing(board, col);
    board[i] = s.turn;
    return { board, turn: -s.turn, last: i };
  }

  function statusConnect4(s) {
    const line = s.last >= 0 ? lineAt(s.board, s.last) : null;
    if (line) return { over: true, reason: "four in a row", winner: s.board[s.last], line };
    if (!movesConnect4(s).length) return { over: true, reason: "board full", winner: 0 };
    return { over: false, reason: null, winner: 0 };
  }

  function evaluateConnect4(board, side) {
    let score = 0;
    for (const cells of WINDOWS) {
      let mine = 0;
      let theirs = 0;
      for (const i of cells) {
        if (board[i] === side) mine++;
        else if (board[i]) theirs++;
      }
      if (mine && theirs) continue;
      if (mine === 3) score += 50;
      else if (mine === 2) score += 8;
      else if (theirs === 3) score -= 50;
      else if (theirs === 2) score -= 8;
    }
    for (let r = 0; r < 6; r++) {
      const v = board[r * 7 + 3];
      if (v) score += v === side ? 6 : -6;
    }
    return score;
  }

  function bestConnect4(state, options = {}) {
    const board = state.board.slice();
    function value(col, side, depth, alpha, beta, ply, tick) {
      const i = landing(board, col);
      board[i] = side;
      let v;
      if (lineAt(board, i)) v = MATE - ply;
      else if (depth <= 1) v = evaluateConnect4(board, side);
      else v = -negamax(-side, depth - 1, -beta, -alpha, ply + 1, tick);
      board[i] = 0;
      return v;
    }
    function negamax(side, depth, alpha, beta, ply, tick) {
      tick();
      let best = -Infinity;
      for (const col of COLUMN_ORDER) {
        if (board[col]) continue;
        const v = value(col, side, depth, alpha, beta, ply, tick);
        if (v > best) best = v;
        if (v > alpha) alpha = v;
        if (alpha >= beta) break;
      }
      return best === -Infinity ? 0 : best;
    }
    return deepen(movesConnect4(state), (col, depth, alpha, tick) => value(col, state.turn, depth, alpha, Infinity, 1, tick), options);
  }

  /* ───────────── Tic-tac-toe ───────────── */
  const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
  const createTtt = () => ({ board: new Array(9).fill(0), turn: 1 });
  const movesTtt = (s) => s.board.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0);

  function statusTtt(s) {
    for (const line of LINES) {
      const v = s.board[line[0]];
      if (v && s.board[line[1]] === v && s.board[line[2]] === v) return { over: true, reason: "three in a row", winner: v, line };
    }
    if (s.board.every(Boolean)) return { over: true, reason: "board full", winner: 0 };
    return { over: false, reason: null, winner: 0 };
  }

  function playTtt(s, i) {
    const board = s.board.slice();
    board[i] = s.turn;
    return { board, turn: -s.turn };
  }

  function scoreTtt(s, ply) {
    const status = statusTtt(s);
    if (status.over) return status.winner ? -(10 - ply) : 0;
    return Math.max(...movesTtt(s).map((i) => -scoreTtt(playTtt(s, i), ply + 1)));
  }

  function bestTtt(state, { random = 0 } = {}) {
    const moves = shuffle(movesTtt(state));
    if (!moves.length) return { move: null };
    if (Math.random() < random) return { move: moves[0] };
    let best = moves[0];
    let score = -Infinity;
    for (const i of moves) {
      const v = -scoreTtt(playTtt(state, i), 1);
      if (v > score) {
        score = v;
        best = i;
      }
    }
    return { move: best, score };
  }

  /* ───────────── Difficulty ───────────── */
  const LEVELS = {
    chess: { casual: { maxDepth: 2, timeMs: 900, noise: 140 }, normal: { maxDepth: 3, timeMs: 1200, noise: 30 }, hard: { timeMs: 1800 } },
    checkers: { casual: { maxDepth: 2, timeMs: 500, noise: 80 }, normal: { maxDepth: 5, timeMs: 900, noise: 15 }, hard: { timeMs: 1500 } },
    connect4: { casual: { maxDepth: 2, timeMs: 500, noise: 60 }, normal: { maxDepth: 5, timeMs: 900, noise: 12 }, hard: { maxDepth: 42, timeMs: 1500 } },
    ttt: { casual: { random: 0.55 }, normal: { random: 0.2 }, hard: { random: 0 } },
  };

  const Engine = {
    chess: { create: () => fromFEN(START), fromFEN, moves: legalChess, play: playChess, status: statusChess, san, perft, squareName, inCheck, best: bestChess },
    checkers: { create: createCheckers, moves: movesCheckers, play: playCheckers, status: statusCheckers, best: bestCheckers },
    connect4: { create: createConnect4, moves: movesConnect4, play: playConnect4, status: statusConnect4, landing, best: bestConnect4 },
    ttt: { create: createTtt, moves: movesTtt, play: playTtt, status: statusTtt, best: bestTtt },
    LEVELS,
    think(game, state, level) {
      const levels = LEVELS[game];
      return Engine[game].best(state, levels[level] || levels.hard);
    },
  };

  if (typeof module !== "undefined" && module.exports) module.exports = Engine;
  else root.MonikaGames = Engine;

  if (typeof WorkerGlobalScope !== "undefined" && root instanceof WorkerGlobalScope) {
    root.onmessage = (ev) => {
      const { id, game, state, level } = ev.data;
      try {
        root.postMessage({ id, ...Engine.think(game, state, level) });
      } catch (err) {
        root.postMessage({ id, error: String(err.message || err) });
      }
    };
  }
})(typeof self !== "undefined" ? self : this);
