/*
 * coach.js - the chess coach logic, ported from detectors.py / chess_coach.py.
 *
 * Works in the browser (needs chess.js loaded first, global Chess) and in node
 * (for the tests). Nothing in here touches the page.
 *
 * Squares are strings ('e4'), colors are 'w' / 'b', piece types 'p n b r q k'.
 * Moves are chess.js verbose moves: {from, to, promotion, flags, san, piece, captured}.
 * Engine lines (pv) are lists of UCI strings ('e2e4', 'e7e8q').
 */
(function (root) {
  'use strict';
  const ChessLib = (typeof Chess !== 'undefined') ? Chess
    : (typeof require !== 'undefined' ? require('./chess.js').Chess : null);

  if (!root.I18N && typeof require !== 'undefined') require('./i18n.js');
  const t = (text, values) => root.I18N.t(text, values);
  const form = (kind, piece) => root.I18N.form(kind, piece);
  const local = text => root.I18N.san(text);

  const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
  const ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  const KNIGHT_JUMPS = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
  const SQUARES = [];
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) SQUARES.push(sqName(f, r));

  function file(sq) { return sq.charCodeAt(0) - 97; }
  function rank(sq) { return sq.charCodeAt(1) - 49; }
  function sqName(f, r) { return String.fromCharCode(97 + f) + (r + 1); }
  function onBoard(f, r) { return f >= 0 && f < 8 && r >= 0 && r < 8; }
  function other(c) { return c === 'w' ? 'b' : 'w'; }
  function distance(a, b) { return Math.max(Math.abs(file(a) - file(b)), Math.abs(rank(a) - rank(b))); }
  function relRank(sq, color) { return color === 'w' ? rank(sq) : 7 - rank(sq); }
  function isLight(sq) { return (file(sq) + rank(sq)) % 2 === 1; }
  function uciOf(mv) { return mv.from + mv.to + (mv.promotion || ''); }

  // =====================================================================
  // Pos: a position with the helpers the detectors need
  // =====================================================================

  // While one move is judged the detectors walk the same lines again and again:
  // positions are remembered then, and forgotten afterwards (see runDetectors)
  let pushed = null;

  class Pos {
    constructor(fen, last) {
      this.c = new ChessLib(fen);
      this.fen = this.c.fen();
      this.last = last || null;       // the move that led here (for zwischenzug)
      this._moves = null;
      this._list = null;
      this._att = {};
    }
    turn() { return this.c.turn(); }
    get(sq) { return this.c.get(sq); }
    typeAt(sq) { const p = this.c.get(sq); return p ? p.type : null; }
    colorAt(sq) { const p = this.c.get(sq); return p ? p.color : null; }
    valueAt(sq) { const p = this.c.get(sq); return p ? VALUE[p.type] : 0; }
    moves() { if (!this._moves) this._moves = this.c.moves({ verbose: true }); return this._moves; }
    find(uci) {
      if (!uci) return null;
      const from = uci.slice(0, 2), to = uci.slice(2, 4), promo = uci[4] || undefined;
      return this.moves().find(m => m.from === from && m.to === to && (m.promotion || undefined) === promo) || null;
    }
    push(mv) {
      if (!pushed) return this.makePush(mv);
      const key = this.fen + uciOf(mv);
      if (!pushed.has(key)) pushed.set(key, this.makePush(mv));
      return pushed.get(key);
    }
    makePush(mv) {
      const c2 = new ChessLib(this.fen);
      const res = c2.move({ from: mv.from, to: mv.to, promotion: mv.promotion });
      return new Pos(c2.fen(), res);
    }
    san(mv) { return mv.san; }
    isCapture(mv) { return /[ce]/.test(mv.flags); }
    isEnPassant(mv) { return mv.flags.indexOf('e') >= 0; }
    isCastling(mv) { return /[kq]/.test(mv.flags); }
    givesCheck(mv) { return this.push(mv).c.in_check(); }
    inCheck() { return this.c.in_check(); }
    isCheckmate() { return this.c.in_checkmate(); }
    isStalemate() { return this.c.in_stalemate(); }
    isOver() { return this.c.game_over(); }
    pieceList() {
      // A Pos never changes, so the list is made only once
      if (!this._list) {
        this._list = [];
        for (const sq of SQUARES) { const p = this.c.get(sq); if (p) this._list.push([sq, p]); }
      }
      return this._list;
    }
    pieces(type, color) { return this.pieceList().filter(([, p]) => p.type === type && p.color === color).map(([s]) => s); }
    king(color) { return this.pieces('k', color)[0]; }

    // Squares attacked by the piece on sq (including squares with own pieces)
    attacks(sq) {
      return this._att[sq] || (this._att[sq] = this.findAttacks(sq));
    }
    findAttacks(sq) {
      const p = this.c.get(sq);
      if (!p) return [];
      const f0 = file(sq), r0 = rank(sq), out = [];
      const ray = (dirs, slide) => {
        for (const [df, dr] of dirs) {
          let f = f0 + df, r = r0 + dr;
          while (onBoard(f, r)) {
            const s = sqName(f, r);
            out.push(s);
            if (!slide || this.c.get(s)) break;
            f += df; r += dr;
          }
        }
      };
      if (p.type === 'p') {
        const dr = p.color === 'w' ? 1 : -1;
        for (const df of [-1, 1]) if (onBoard(f0 + df, r0 + dr)) out.push(sqName(f0 + df, r0 + dr));
      } else if (p.type === 'n') ray(KNIGHT_JUMPS, false);
      else if (p.type === 'k') ray(ROOK_DIRS.concat(BISHOP_DIRS), false);
      else if (p.type === 'b') ray(BISHOP_DIRS, true);
      else if (p.type === 'r') ray(ROOK_DIRS, true);
      else if (p.type === 'q') ray(ROOK_DIRS.concat(BISHOP_DIRS), true);
      return out;
    }
    attackers(color, sq) {
      return this.pieceList().filter(([s, p]) => p.color === color && this.attacks(s).indexOf(sq) >= 0).map(([s]) => s);
    }
    isAttackedBy(color, sq) { return this.attackers(color, sq).length > 0; }

    // If the piece on sq is pinned to its own king: the squares of the pin line, else null
    pinLine(color, sq) {
      const k = this.king(color);
      if (!k || k === sq) return null;
      const df = Math.sign(file(sq) - file(k)), dr = Math.sign(rank(sq) - rank(k));
      const straight = file(sq) === file(k) || rank(sq) === rank(k);
      const diagonal = Math.abs(file(sq) - file(k)) === Math.abs(rank(sq) - rank(k));
      if (!straight && !diagonal) return null;
      const line = [];
      let f = file(k) + df, r = rank(k) + dr, passed = false;
      while (onBoard(f, r)) {
        const s = sqName(f, r);
        line.push(s);
        const p = this.c.get(s);
        if (p) {
          if (!passed) {
            if (s !== sq) return null;        // something else blocks first
            passed = true;
          } else {
            const ok = p.color !== color && (p.type === 'q' || (straight ? p.type === 'r' : p.type === 'b'));
            return ok ? line : null;
          }
        }
        f += df; r += dr;
      }
      return null;
    }
    isPinned(color, sq) { return this.pinLine(color, sq) !== null; }

    // Same position with the other side to move (not allowed while in check)
    nullMove() {
      if (this.inCheck()) return null;
      const parts = this.fen.split(' ');
      parts[1] = parts[1] === 'w' ? 'b' : 'w';
      parts[3] = '-';
      const p = new Pos(parts.join(' '));
      return p.fen.split(' ')[1] === parts[1] ? p : null;
    }
  }

  // Play the first n moves of a UCI line
  function playLine(pos, line, n) {
    let p = pos;
    for (const u of (line || []).slice(0, n)) {
      const mv = p.find(u);
      if (!mv) break;
      p = p.push(mv);
    }
    return p;
  }

  // Walk a line: returns [{pos, mv}] with pos = position before mv
  function walkLine(pos, line, n) {
    const out = [];
    let p = pos;
    for (const u of (line || []).slice(0, n)) {
      const mv = p.find(u);
      if (!mv) break;
      out.push({ pos: p, mv: mv });
      p = p.push(mv);
    }
    return out;
  }

  // =====================================================================
  // General helpers (same names as in detectors.py)
  // =====================================================================

  function defenders(pos, sq, color) {
    return pos.attackers(color, sq).filter(s => {
      const line = pos.pinLine(color, s);
      return line === null || line.indexOf(sq) >= 0;
    });
  }
  function isDefended(pos, sq, color) { return defenders(pos, sq, color).length > 0; }
  function queensOnBoard(pos) { return pos.pieces('q', 'w').length > 0 && pos.pieces('q', 'b').length > 0; }
  function material(pos, color) {
    return pos.pieceList().filter(([, p]) => p.color === color && p.type !== 'k').reduce((a, [, p]) => a + VALUE[p.type], 0);
  }
  function nonPawnMaterial(pos, color) {
    return pos.pieceList().filter(([, p]) => p.color === color && p.type !== 'k' && p.type !== 'p')
      .reduce((a, [, p]) => a + VALUE[p.type], 0);
  }
  function isEndgame(pos) {
    const t = nonPawnMaterial(pos, 'w') + nonPawnMaterial(pos, 'b');
    if (!queensOnBoard(pos) && t <= 26) return true;
    return t <= 20;
  }
  function endgameType(pos) {
    const kinds = new Set(pos.pieceList().map(([, p]) => p.type).filter(t => t !== 'k' && t !== 'p'));
    const only = (...ts) => kinds.size > 0 && [...kinds].every(k => ts.indexOf(k) >= 0);
    if (kinds.size === 0) return 'King and pawn ending';
    if (kinds.size === 1 && kinds.has('r')) return 'Rook ending';
    if (kinds.size === 1 && kinds.has('q')) return 'Queen ending';
    if (kinds.size === 1 && kinds.has('b')) {
      const wb = pos.pieces('b', 'w'), bb = pos.pieces('b', 'b');
      if (wb.length === 1 && bb.length === 1 && isLight(wb[0]) !== isLight(bb[0])) return 'Opposite-colored bishop ending';
      return 'Bishop ending';
    }
    if (kinds.size === 1 && kinds.has('n')) return 'Knight ending';
    if (only('n', 'b')) return 'Minor piece ending';
    if (only('r', 'n', 'b')) return 'Rook and minor piece ending';
    return 'Endgame';
  }
  function isPassed(pos, sq, color) {
    const f = file(sq), r = rank(sq);
    return !pos.pieces('p', other(color)).some(ep =>
      Math.abs(file(ep) - f) <= 1 && (color === 'w' ? rank(ep) > r : rank(ep) < r));
  }
  function centerDistance(sq) {
    let best = 9;
    for (const cf of [3, 4]) for (const cr of [3, 4])
      best = Math.min(best, Math.max(Math.abs(file(sq) - cf), Math.abs(rank(sq) - cr)));
    return best;
  }
  function forkedTargets(pos, sq, attackerColor) {
    const piece = pos.get(sq);
    if (!piece) return [];
    const victim = other(attackerColor);
    return pos.attacks(sq).filter(s => {
      const t = pos.get(s);
      if (!t || t.color !== victim || t.type === 'p') return false;
      return t.type === 'k' || VALUE[t.type] > VALUE[piece.type] || !isDefended(pos, s, victim);
    });
  }
  function kingHasAir(pos, color) {
    const k = pos.king(color);
    for (const [df, dr] of ROOK_DIRS.concat(BISHOP_DIRS)) {
      const f = file(k) + df, r = rank(k) + dr;
      if (!onBoard(f, r)) continue;
      const s = sqName(f, r), occ = pos.get(s);
      if (occ && occ.color === color) continue;
      if (!pos.isAttackedBy(other(color), s)) return true;
    }
    return false;
  }
  function linePairs(pos, sq) {
    const p = pos.get(sq);
    if (!p) return [];
    const dirs = p.type === 'r' ? ROOK_DIRS : p.type === 'b' ? BISHOP_DIRS : p.type === 'q' ? ROOK_DIRS.concat(BISHOP_DIRS) : null;
    if (!dirs) return [];
    const pairs = [];
    for (const [df, dr] of dirs) {
      const found = [];
      let f = file(sq) + df, r = rank(sq) + dr;
      while (onBoard(f, r) && found.length < 2) {
        const s = sqName(f, r);
        if (pos.get(s)) found.push(s);
        f += df; r += dr;
      }
      if (found.length === 2) pairs.push(found);
    }
    return pairs;
  }

  // =====================================================================
  // Motifs: does this move create pattern X? (pos = before the move)
  // =====================================================================

  function motifFork(pos, mv) {
    const color = pos.turn(), b = pos.push(mv);
    if (b.isCheckmate()) return false;
    return forkedTargets(b, mv.to, color).length >= 2;
  }
  function motifSkewer(pos, mv) {
    const color = pos.turn(), b = pos.push(mv), sliderValue = b.valueAt(mv.to);
    for (const [front, back] of linePairs(b, mv.to)) {
      const fp = b.get(front), bp = b.get(back);
      if (fp.color === color || bp.color === color || bp.type === 'p') continue;
      if (VALUE[fp.type] > VALUE[bp.type] &&
        (fp.type === 'k' || VALUE[fp.type] > sliderValue || !isDefended(b, front, other(color)))) return true;
    }
    return false;
  }
  function motifPin(pos, mv) {
    const color = pos.turn(), b = pos.push(mv);
    for (const [front, back] of linePairs(b, mv.to)) {
      const fp = b.get(front), bp = b.get(back);
      if (fp.color === color || bp.color === color || fp.type === 'p') continue;
      if (bp.type !== 'k' && bp.type !== 'q') continue;
      if (VALUE[fp.type] >= VALUE[bp.type]) continue;
      const att = b.attackers(color, front), def = b.attackers(other(color), front);
      const cheapest = att.length ? Math.min(...att.map(a => b.valueAt(a))) : 99;
      if (cheapest < VALUE[fp.type] || att.length > def.length) return true;
    }
    return false;
  }
  function motifDiscovered(pos, mv) {
    const color = pos.turn(), b = pos.push(mv);
    for (const [sq, p] of b.pieceList()) {
      if (p.color !== color || sq === mv.to || 'rbq'.indexOf(p.type) < 0) continue;
      const beforeP = pos.get(sq);
      const before = (beforeP && beforeP.type === p.type && beforeP.color === p.color) ? pos.attacks(sq) : [];
      const fresh = b.attacks(sq).filter(s => before.indexOf(s) < 0);
      for (const t of fresh) {
        const tp = b.get(t);
        if (tp && tp.color !== color && ('kqr'.indexOf(tp.type) >= 0 ||
          (tp.type !== 'p' && !isDefended(b, t, other(color))))) {
          if (b.inCheck() || pos.isCapture(mv) || forkedTargets(b, mv.to, color).length) return true;
        }
      }
    }
    return false;
  }
  function motifDoubleCheck(pos, mv) {
    const b = pos.push(mv), k = b.king(b.turn());
    return b.attackers(other(b.turn()), k).length >= 2;
  }
  function motifTrapped(pos, mv) {
    const color = pos.turn(), b = pos.push(mv);
    if (b.inCheck()) return false;
    for (const [sq, p] of b.pieceList()) {
      if (p.color === color || p.type === 'p' || p.type === 'k') continue;
      const att = b.attackers(color, sq);
      if (!att.length) continue;
      const cheapest = Math.min(...att.map(a => b.valueAt(a)));
      if (cheapest >= VALUE[p.type] && isDefended(b, sq, other(color))) continue;
      let escape = false;
      for (const reply of b.moves()) {
        if (reply.from !== sq) continue;
        if (b.isCapture(reply) && b.valueAt(reply.to) >= VALUE[p.type]) { escape = true; break; }
        const t = b.push(reply);
        if (!t.isAttackedBy(color, reply.to)) { escape = true; break; }
      }
      if (!escape) return true;
    }
    return false;
  }
  function motifRemoveDefender(pos, mv) {
    if (!pos.isCapture(mv) || pos.isEnPassant(mv)) return false;
    const color = pos.turn();
    const guarded = pos.attacks(mv.to).filter(s => {
      const p = pos.get(s);
      return p && p.color !== color && p.type !== 'p' && p.type !== 'k';
    });
    const b = pos.push(mv);
    return guarded.some(s => b.get(s) && b.isAttackedBy(color, s) && !isDefended(b, s, other(color)));
  }

  // =====================================================================
  // Detectors. m = moment (see buildMoment). Same ids as rules.json.
  // =====================================================================

  const after = m => m._after || (m._after = m.board.push(m.played));
  const afterBest = m => m._afterBest || (m._afterBest = m.best ? m.board.push(m.best) : m.board);
  const hasBest = m => m.best && uciOf(m.best) !== uciOf(m.played);

  const T = {};   // tactical
  const E = {};   // endgame
  const P = {};   // positional

  T.missed_mate = m => m.mateBefore !== null && m.mateBefore > 0 && (m.mateAfter === null || m.mateAfter <= 0);

  T.smothered_mate = m => {
    if (!T.missed_mate(m)) return false;
    const tb = playLine(m.board, m.pvBest, 9);
    if (!tb.isCheckmate() || !tb.last || tb.typeAt(tb.last.to) !== 'n') return false;
    const k = tb.king(tb.turn());
    for (const [df, dr] of ROOK_DIRS.concat(BISHOP_DIRS)) {
      const f = file(k) + df, r = rank(k) + dr;
      if (!onBoard(f, r)) continue;
      const p = tb.get(sqName(f, r));
      if (!p || p.color !== tb.turn()) return false;
    }
    return true;
  };

  T.back_rank = m => {
    if (m.mateAfter === null || m.mateAfter >= 0) return false;
    const b = after(m);
    if (relRank(b.king(m.color), m.color) !== 0) return false;
    const tb = playLine(b, m.pvAfter, 9);
    if (!tb.isCheckmate() || tb.turn() !== m.color || !tb.last) return false;
    const msq = tb.last.to, mp = tb.get(msq);
    return mp && (mp.type === 'r' || mp.type === 'q') && relRank(msq, m.color) === 0 && relRank(tb.king(m.color), m.color) === 0;
  };

  T.mate_threat_allowed = m => {
    if (m.mateAfter !== null && m.mateAfter < 0 &&
      (m.mateBefore === null || m.mateBefore > 0 || m.mateAfter > m.mateBefore)) return true;
    if (!m.pvAfter.length) return false;
    const tb = playLine(after(m), m.pvAfter, 1);
    if (tb.turn() !== m.color || tb.inCheck() || tb.isOver()) return false;
    const nb = tb.nullMove();
    if (!nb) return false;
    return nb.moves().some(mv => mv.san.indexOf('#') >= 0);
  };

  T.greek_gift_allowed = m => {
    const target = m.color === 'b' ? 'h7' : 'h2';
    return walkLine(after(m), m.pvAfter, 4).some(({ pos, mv }, i) =>
      i % 2 === 0 && mv.to === target && pos.isCapture(mv) && pos.typeAt(mv.from) === 'b' && pos.givesCheck(mv));
  };

  T.keep_a_defender_near_the_king = m => {
    const home = m.color === 'b' ? 'f6' : 'f3';
    if (m.played.from !== home || m.board.typeAt(home) !== 'n') return false;
    const k = m.board.king(m.color);
    return file(k) >= 5 && relRank(k, m.color) === 0;
  };

  T.perpetual_check = m => {
    if (!hasBest(m) || m.cpBefore < -80 || m.cpBefore > 80 || m.cpAfter > -200) return false;
    const steps = walkLine(m.board, m.pvBest, 7);
    if (steps.length < 3) return false;
    return steps.every(({ pos, mv }, i) => i % 2 === 1 || pos.givesCheck(mv));
  };

  T.greek_gift_sacrifice = m => {
    if (!hasBest(m)) return false;
    const target = m.color === 'w' ? 'h7' : 'h2';
    return m.best.to === target && m.board.typeAt(m.best.from) === 'b' &&
      m.board.isCapture(m.best) && m.board.givesCheck(m.best);
  };

  T.sacrifice_on_f7_f2 = m => {
    if (!hasBest(m) || moveNumber(m.board) > 15) return false;
    const target = m.color === 'w' ? 'f7' : 'f2';
    return m.best.to === target && m.board.isCapture(m.best) && 'bn'.indexOf(m.board.typeAt(m.best.from)) >= 0;
  };

  T.double_check = m => hasBest(m) && motifDoubleCheck(m.board, m.best);

  T.trade_when_ahead = m => {
    if (m.cpBefore < 300 || !queensOnBoard(m.board)) return false;
    const myQ = m.board.pieces('q', m.color), theirQ = m.board.pieces('q', other(m.color));
    const trade = m.board.moves().find(mv => myQ.indexOf(mv.from) >= 0 && theirQ.indexOf(mv.to) >= 0);
    return !!trade && uciOf(trade) !== uciOf(m.played);
  };

  // The better move can't simply be taken: otherwise it is a trade, not a fork or a pin
  const staysOn = m => { const s = walkLine(m.board, m.pvBest, 2)[1]; return !s || s.mv.to !== m.best.to; };
  T.missed_fork = m => hasBest(m) && staysOn(m) && motifFork(m.board, m.best);
  T.skewer = m => hasBest(m) && motifSkewer(m.board, m.best);
  T.discovered_attack = m => hasBest(m) && motifDiscovered(m.board, m.best);
  T.remove_the_defender = m => hasBest(m) && motifRemoveDefender(m.board, m.best);
  T.trapped_piece = m => hasBest(m) && motifTrapped(m.board, m.best);
  T.absolute_pin = m => hasBest(m) && staysOn(m) && motifPin(m.board, m.best);

  T.promotion_tactics = m => {
    if (!hasBest(m) || m.board.typeAt(m.best.from) !== 'p') return false;
    return !!m.best.promotion || relRank(m.best.to, m.color) === 6;
  };

  T.zwischenzug = m => {
    if (!hasBest(m) || !m.board.last) return false;
    const last = m.board.last;
    const recapture = m.board.isCapture(m.played) && m.played.to === last.to;
    if (!recapture) return false;
    return m.best.to !== last.to && (m.board.givesCheck(m.best) || m.board.isCapture(m.best));
  };

  T.missed_free_material = m => {
    if (!hasBest(m) || !m.board.isCapture(m.best) || m.board.isEnPassant(m.best)) return false;
    if (m.board.isCapture(m.played) && m.played.to === m.best.to) return false;
    const victim = m.board.get(m.best.to), attacker = m.board.get(m.best.from);
    if (!victim || victim.type === 'p') return false;
    return !isDefended(m.board, m.best.to, other(m.color)) || VALUE[victim.type] > VALUE[attacker.type];
  };

  // Both moves capture on the same square, but with a different piece
  T.recapture_right_piece = m => hasBest(m) && m.board.isCapture(m.played) && m.board.isCapture(m.best) &&
    m.played.to === m.best.to && m.played.from !== m.best.from;

  // A strong capture or check was there, usually while already better
  T.missed_winning_move = m => {
    if (!hasBest(m) || !(m.board.isCapture(m.best) || m.board.givesCheck(m.best))) return false;
    if (m.board.isCapture(m.played) && m.played.to === m.best.to) return false;
    return m.cpBefore >= 150 && m.cpBefore - m.cpAfter >= 150;
  };

  // I captured with a valuable piece and simply got recaptured
  T.count_the_captures = m => {
    if (!m.board.isCapture(m.played) || m.board.isEnPassant(m.played)) return false;
    const s = walkLine(after(m), m.pvAfter, 1)[0];
    if (!s || !s.pos.isCapture(s.mv) || s.mv.to !== m.played.to) return false;
    return m.board.valueAt(m.played.to) < VALUE[m.board.typeAt(m.played.from)];
  };

  // A check that achieves nothing: he just steps away
  T.pointless_check = m => hasBest(m) && m.board.givesCheck(m.played) && !m.board.isCapture(m.played) &&
    !m.board.givesCheck(m.best) && m.cpBefore - m.cpAfter >= 100;

  // My move offered a trade (he takes with an equal piece) and the result is bad for me
  T.trade_into_worse = m => {
    const s = walkLine(after(m), m.pvAfter, 1)[0];
    if (!s || !s.pos.isCapture(s.mv) || s.mv.to !== m.played.to) return false;
    const mine = VALUE[m.board.typeAt(m.played.from)];
    const his = VALUE[s.pos.typeAt(s.mv.from)];
    return mine >= 3 && mine === his && isDefended(s.pos, m.played.to, m.color) && m.cpAfter <= -100;
  };

  T.ignored_threat = m => {
    if (!m.pvAfter.length) return false;
    const b = m.board, threatened = new Set();
    for (const [sq, p] of b.pieceList()) {
      if (p.color !== m.color || p.type === 'p' || p.type === 'k') continue;
      const att = b.attackers(other(m.color), sq);
      if (!att.length) continue;
      const cheapest = Math.min(...att.map(a => b.valueAt(a)));
      if (cheapest < VALUE[p.type] || !isDefended(b, sq, m.color)) threatened.add(sq);
    }
    if (!threatened.size || threatened.has(m.played.from)) return false;
    return walkLine(after(m), m.pvAfter, 3).some(({ pos, mv }, i) =>
      i % 2 === 0 && pos.isCapture(mv) && threatened.has(mv.to));
  };

  T.queen_pawn_grab = m => {
    if (m.board.typeAt(m.played.from) !== 'q' || m.board.typeAt(m.played.to) !== 'p') return false;
    return distance(m.board.king(m.color), m.played.to) >= 4 && m.cpAfter < m.cpBefore - 150;
  };

  T.fork_allowed = m => {
    const steps = walkLine(after(m), m.pvAfter, 4);
    for (let i = 0; i < Math.min(3, steps.length); i += 2) {
      const { pos, mv } = steps[i];
      if (motifFork(pos, mv)) {
        const nxt = steps[i + 1];
        if (!(nxt && nxt.mv.to === mv.to)) return true;   // recaptured at once: a decoy, not a fork
      }
    }
    return false;
  };

  T.skewer_allowed = m => {
    const s = walkLine(after(m), m.pvAfter, 1)[0];
    return !!s && motifSkewer(s.pos, s.mv);
  };
  T.discovered_attack_allowed = m => {
    const s = walkLine(after(m), m.pvAfter, 1)[0];
    return !!s && motifDiscovered(s.pos, s.mv);
  };

  T.pin_allowed = m => {
    if (!m.pvAfter.length) return false;
    const b = after(m);
    const before = new Set(b.pieceList().filter(([s, p]) => p.color === m.color && b.isPinned(m.color, s)).map(([s]) => s));
    const tb = playLine(b, m.pvAfter, 1);
    return tb.pieceList().some(([s, p]) => p.color === m.color && p.type !== 'p' && !before.has(s) && tb.isPinned(m.color, s));
  };

  T.loose_piece = m => {
    const s = walkLine(after(m), m.pvAfter, 1)[0];
    if (!s || !s.pos.isCapture(s.mv) || s.pos.isEnPassant(s.mv)) return false;
    const b = s.pos, victim = b.get(s.mv.to), attacker = b.get(s.mv.from);
    if (!victim) return false;
    // He takes back after a fair trade: that is not a loose piece
    if (s.mv.to === m.played.to && m.board.isCapture(m.played) && m.board.valueAt(m.played.to) >= VALUE[victim.type]) return false;
    const undefended = !isDefended(b, s.mv.to, m.color);
    if (victim.type === 'p') return undefended;
    return undefended || VALUE[attacker.type] < VALUE[victim.type];
  };

  T.checks_first = m => {
    const s = walkLine(after(m), m.pvAfter, 1)[0];
    return !!s && s.pos.givesCheck(s.mv);
  };

  T.king_walk = m => m.board.typeAt(m.played.from) === 'k' && !m.board.isCastling(m.played) && T.checks_first(m);

  T.pawn_to_attacked_square = m => {
    if (m.board.typeAt(m.played.from) !== 'p' || m.board.isCapture(m.played)) return false;
    const b = after(m), sq = m.played.to;
    return b.attackers(other(m.color), sq).length > b.attackers(m.color, sq).length;
  };

  // ---- endgame ----

  E.avoid_stalemate = m => m.cpBefore >= 300 && (after(m).isStalemate() || playLine(after(m), m.pvAfter, 8).isStalemate());

  E.opposition = m => {
    if (m.board.pieceList().some(([, p]) => p.type !== 'k' && p.type !== 'p')) return false;
    return hasBest(m) && m.board.typeAt(m.best.from) === 'k';
  };

  E.passed_pawns_must_be_pushed = m => {
    if (!hasBest(m) || m.board.typeAt(m.best.from) !== 'p' || m.board.isCapture(m.best)) return false;
    return isPassed(m.board, m.best.from, m.color) && m.played.from !== m.best.from;
  };

  E.rook_behind_the_passed_pawn = m => {
    if (!hasBest(m) || m.board.typeAt(m.best.from) !== 'r') return false;
    const behind = (b, rsq) => ['w', 'b'].some(c => b.pieces('p', c).some(p =>
      file(p) === file(rsq) && isPassed(b, p, c) && (c === 'w' ? rank(rsq) < rank(p) : rank(rsq) > rank(p))));
    const playedRook = m.board.typeAt(m.played.from) === 'r';
    return behind(m.board, m.best.to) && !(playedRook && behind(m.board, m.played.to));
  };

  E.activate_the_king = m => {
    if (!hasBest(m)) return false;
    if (m.board.typeAt(m.best.from) !== 'k' || m.board.typeAt(m.played.from) === 'k') return false;
    return centerDistance(m.best.to) < centerDistance(m.best.from);
  };

  E.defend_rook_endgames_actively = m => {
    if (!hasBest(m) || endgameType(m.board) !== 'Rook ending') return false;
    if (m.board.typeAt(m.played.from) !== 'r' || m.board.typeAt(m.best.from) !== 'r') return false;
    return afterBest(m).attacks(m.best.to).length >= after(m).attacks(m.played.to).length + 4;
  };

  // ---- positional: compare after-played with after-best ----

  const START_MINORS = { w: ['b1', 'g1', 'c1', 'f1'], b: ['b8', 'g8', 'c8', 'f8'] };
  const CENTER = ['d4', 'e4', 'd5', 'e5'];

  function features(pos, color) {
    const f = {};
    const ownPawnFiles = new Set(pos.pieces('p', color).map(file));
    f.openFileRooks = pos.pieces('r', color).filter(r => !ownPawnFiles.has(file(r))).length;
    f.undeveloped = START_MINORS[color].filter(s => { const p = pos.get(s); return p && p.color === color && (p.type === 'n' || p.type === 'b'); }).length;
    f.bishopPair = pos.pieces('b', color).length >= 2;
    f.center = CENTER.reduce((a, s) => a + pos.attackers(color, s).length + (pos.typeAt(s) === 'p' && pos.colorAt(s) === color ? 2 : 0), 0);
    f.outposts = pos.pieces('n', color).filter(n => {
      if (relRank(n, color) < 3 || relRank(n, color) > 5) return false;
      const supported = pos.attackers(color, n).some(a => pos.typeAt(a) === 'p');
      const attackable = pos.pieces('p', other(color)).some(ep =>
        Math.abs(file(ep) - file(n)) === 1 && (color === 'w' ? rank(ep) > rank(n) : rank(ep) < rank(n)));
      return supported && !attackable;
    }).length;
    const k = pos.king(color), step = color === 'w' ? 1 : -1;
    f.shield = pos.pieces('p', color).filter(p => Math.abs(file(p) - file(k)) <= 1 &&
      (rank(p) - rank(k)) * step >= 1 && (rank(p) - rank(k)) * step <= 2).length;
    f.oppMobility = pos.turn() !== color ? pos.moves().length : 0;
    const nb = pos.turn() !== color ? pos.nullMove() : null;
    f.myMobility = nb ? nb.moves().length : 0;
    return f;
  }
  const featurePair = m => m._fp || (m._fp = [features(after(m), m.color), features(afterBest(m), m.color)]);

  P.make_your_king_safe_before_attacking = m => {
    if (!hasBest(m) || isEndgame(m.board)) return false;
    const b = m.board;
    if (b.typeAt(m.best.from) !== 'k' || b.isCastling(m.best) || b.typeAt(m.played.from) === 'k') return false;
    const exposure = (pos, sq) => {
      const onFile = pos.pieceList().filter(([s, p]) => p.color !== m.color && (p.type === 'r' || p.type === 'q') && file(s) === file(sq)).length;
      let around = 0;
      for (const [df, dr] of ROOK_DIRS.concat(BISHOP_DIRS)) {
        const f = file(sq) + df, r = rank(sq) + dr;
        if (onBoard(f, r) && pos.isAttackedBy(other(m.color), sqName(f, r))) around++;
      }
      return onFile * 3 + around;
    };
    return exposure(afterBest(m), m.best.to) < exposure(b, m.best.from);
  };
  // The better move was a pawn break: a pawn move that attacks his pawns or pieces
  P.pawn_breaks = m => {
    if (!hasBest(m) || m.board.typeAt(m.best.from) !== 'p' || m.board.typeAt(m.played.from) === 'p') return false;
    if (m.board.isCapture(m.best)) return m.board.typeAt(m.best.to) === 'p';
    const b = afterBest(m);
    return b.attacks(m.best.to).some(s => b.colorAt(s) === other(m.color));
  };

  // His pieces aim at the squares around my king more after my move than after the better one
  P.king_under_fire = m => {
    if (!hasBest(m) || isEndgame(m.board)) return false;
    const danger = pos => {
      const k = pos.king(m.color), zone = [k];
      for (const [df, dr] of ROOK_DIRS.concat(BISHOP_DIRS)) {
        const f = file(k) + df, r = rank(k) + dr;
        if (onBoard(f, r)) zone.push(sqName(f, r));
      }
      const attackers = new Set();
      zone.forEach(s => pos.attackers(other(m.color), s).forEach(a => { if (pos.typeAt(a) !== 'p' && pos.typeAt(a) !== 'k') attackers.add(a); }));
      return attackers.size;
    };
    const tb = playLine(after(m), m.pvAfter, 1);   // after his best reply
    const tbBest = playLine(afterBest(m), m.pvBest.slice(1), 1);
    return danger(tb) >= 3 && danger(tb) - danger(tbBest) >= 1;
  };

  P.castle_early = m => hasBest(m) && moveNumber(m.board) <= 20 && m.board.isCastling(m.best) && !m.board.isCastling(m.played);
  P.develop_your_pieces = m => {
    if (!hasBest(m) || moveNumber(m.board) > 15) return false;
    const [p, b] = featurePair(m); return b.undeveloped < p.undeveloped;
  };
  P.simplify_when_ahead = m => {
    if (!hasBest(m) || !m.board.isCapture(m.best)) return false;
    if (material(m.board, m.color) - material(m.board, other(m.color)) < 3) return false;
    const victim = m.board.typeAt(m.best.to), attacker = m.board.typeAt(m.best.from);
    if (!victim || victim === 'p' || VALUE[victim] !== VALUE[attacker]) return false;
    return isDefended(m.board, m.best.to, other(m.color));
  };
  P.rooks_belong_on_open_files = m => { if (!hasBest(m)) return false; const [p, b] = featurePair(m); return b.openFileRooks > p.openFileRooks; };
  P.knights_need_outposts = m => { if (!hasBest(m)) return false; const [p, b] = featurePair(m); return b.outposts > p.outposts; };
  P.bishop_pair_advantage = m => {
    if (!hasBest(m) || m.board.pieces('b', m.color).length < 2) return false;
    // after his reply: a bishop that captured something is only gone when he takes back
    const pair = pos => pos.pieces('b', m.color).length >= 2;
    return pair(playLine(afterBest(m), m.pvBest.slice(1), 1)) && !pair(playLine(after(m), m.pvAfter, 1));
  };
  P.fight_for_the_center = m => {
    if (!hasBest(m) || moveNumber(m.board) > 15) return false;
    const [p, b] = featurePair(m); return b.center - p.center >= 2;
  };
  P.don_t_weaken_your_king_s_pawns_without_reason = m => {
    if (!hasBest(m) || m.board.typeAt(m.played.from) !== 'p') return false;
    const [p, b] = featurePair(m); return p.shield < b.shield;
  };
  P.restrict_his_pieces = m => {
    if (!hasBest(m)) return false;
    const [p, b] = featurePair(m); return p.oppMobility - b.oppMobility >= Math.max(6, Math.floor(p.oppMobility / 5));
  };
  P.improve_your_worst_piece = m => { if (!hasBest(m)) return false; const [p, b] = featurePair(m); return b.myMobility - p.myMobility >= 6; };

  // Priority order, same as detectors.py
  const ORDER = {
    endgame: ['avoid_stalemate', 'opposition', 'passed_pawns_must_be_pushed', 'rook_behind_the_passed_pawn',
      'activate_the_king', 'defend_rook_endgames_actively'],
    tactical: ['missed_mate', 'smothered_mate', 'back_rank', 'mate_threat_allowed', 'greek_gift_allowed',
      'keep_a_defender_near_the_king', 'perpetual_check', 'greek_gift_sacrifice', 'sacrifice_on_f7_f2',
      'double_check', 'trade_when_ahead', 'missed_fork', 'skewer', 'discovered_attack', 'remove_the_defender',
      'trapped_piece', 'absolute_pin', 'promotion_tactics', 'zwischenzug', 'recapture_right_piece',
      'missed_free_material', 'missed_winning_move', 'count_the_captures', 'trade_into_worse',
      'ignored_threat', 'queen_pawn_grab', 'fork_allowed', 'skewer_allowed', 'discovered_attack_allowed',
      'pin_allowed', 'loose_piece', 'king_walk', 'pawn_to_attacked_square', 'pointless_check', 'checks_first'],
    positional: ['make_your_king_safe_before_attacking', 'king_under_fire', 'pawn_breaks', 'castle_early', 'develop_your_pieces',
      'simplify_when_ahead', 'rooks_belong_on_open_files', 'knights_need_outposts', 'bishop_pair_advantage',
      'fight_for_the_center', 'don_t_weaken_your_king_s_pawns_without_reason', 'restrict_his_pieces',
      'improve_your_worst_piece'],
  };
  const GROUPS = { endgame: E, tactical: T, positional: P };
  const ALL_IDS = [].concat(ORDER.endgame, ORDER.tactical, ORDER.positional);

  // A specific rule that makes a more general one superfluous: { specific: [general, ...] }
  const REPLACES = {};

  function runDetectors(m) {
    let hits = [];
    const run = g => {
      for (const id of ORDER[g]) {
        try { if (GROUPS[g][id](m)) hits.push(id); } catch (e) { /* a broken detector never stops the coach */ }
      }
    };
    if (isEndgame(m.board)) run('endgame');
    run('tactical');
    if (hits.length < 2) run('positional');
    // Walking into mate is always the first lesson
    if (m.mateAfter !== null && m.mateAfter < 0) {
      const mate = ['mate_on_g7_g2_with_queen_and_bishop', 'back_rank', 'mate_threat_allowed'].filter(id => hits.indexOf(id) >= 0);
      hits = mate.concat(hits.filter(id => mate.indexOf(id) < 0));
    }
    const gone = new Set();
    hits.forEach(id => (REPLACES[id] || []).forEach(g => gone.add(g)));
    return hits.filter(id => !gone.has(id));
  }

  /*
   * More detectors, see detectors.js. add(helpers) returns
   * { endgame, tactical, positional, replaces }, each group an object { ruleId: m => true/false }.
   * They run in the order in which they are written, 'after' puts them behind an existing rule.
   */
  function extend(add) {
    const more = add({
      VALUE, ROOK_DIRS, BISHOP_DIRS, KNIGHT_JUMPS, START_MINORS, CENTER, T, E, P,
      file, rank, sqName, onBoard, other, distance, relRank, isLight, uciOf, playLine, walkLine,
      isDefended, queensOnBoard, material, nonPawnMaterial, isEndgame, endgameType, isPassed, centerDistance,
      forkedTargets, kingHasAir, linePairs, motifFork, motifSkewer, motifPin, motifDiscovered,
      after, afterBest, hasBest, features, featurePair, enPrise, mateThreats, moveNumber,
    });
    for (const g of ['endgame', 'tactical', 'positional']) {
      let at = 0;
      for (const id of Object.keys(more[g])) {
        if (id === 'after') continue;
        GROUPS[g][id] = more[g][id];
        const behind = more.after[id];
        if (behind) at = ORDER[g].indexOf(behind) + 1;
        ORDER[g].splice(at++, 0, id);
        ALL_IDS.push(id);
      }
    }
    Object.assign(REPLACES, more.replaces);
  }

  // =====================================================================
  // Moments, scores, openings
  // =====================================================================

  function moveNumber(pos) { return parseInt(pos.fen.split(' ')[5], 10) || 1; }
  function moveLabel(pos, mv) { return moveNumber(pos) + (pos.turn() === 'w' ? '.' : '...') + mv.san; }
  function winChance(cp) { return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1); }
  function scoreCp(cp, mate) {
    if (mate !== null && mate !== undefined) return mate > 0 ? 10000 - mate : (mate === 0 ? 10000 : -10000 - mate);
    return cp;
  }

  /*
   * Build a moment from two engine answers.
   * infoBefore / infoAfter: {cp, mate, pv} from the side to move in that position
   * (as UCI gives it). infoAfter is null when the move ended the game.
   */
  function buildMoment(pos, mv, infoBefore, infoAfter) {
    const color = pos.turn();
    const posAfter = pos.push(mv);
    let cpA, mateA;
    if (!infoAfter) {
      if (posAfter.isCheckmate()) { cpA = 10000; mateA = 0; } else { cpA = 0; mateA = null; }
    } else {
      mateA = infoAfter.mate !== null ? -infoAfter.mate : null;   // flip to the mover's view
      cpA = infoAfter.mate !== null ? scoreCp(null, mateA) : -infoAfter.cp;
    }
    const mateB = infoBefore.mate;
    const cpB = scoreCp(infoBefore.cp, mateB);
    const best = pos.find(infoBefore.pv[0]);
    const m = {
      label: moveLabel(pos, mv), board: pos, played: mv, best: best,
      pvBest: infoBefore.pv || [], pvAfter: infoAfter ? (infoAfter.pv || []) : [],
      color: color, cpBefore: cpB, cpAfter: cpA, mateBefore: mateB, mateAfter: mateA,
      winLoss: winChance(cpB) - winChance(cpA),
      phase: isEndgame(pos) ? endgameType(pos) : '',
      sameAsBest: !!best && uciOf(best) === uciOf(mv),
      rules: [],
    };
    m.allowsMate = mateA !== null && mateA < 0 && (mateB === null || mateB > 0);
    if (!m.sameAsBest) {
      pushed = new Map();
      try { m.rules = runDetectors(m); } finally { pushed = null; }
      // Only needed while judging, m itself stays in memory with the game
      Object.keys(m).filter(k => k[0] === '_').forEach(k => delete m[k]);
    }
    return m;
  }

  // =====================================================================
  // Explanations in words
  // =====================================================================

  const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

  // My pieces (non-pawns) that are attacked and undefended, or attacked by something cheaper
  function enPrise(pos, color) {
    const out = [];
    for (const [sq, p] of pos.pieceList()) {
      if (p.color !== color || p.type === 'k') continue;
      const att = pos.attackers(other(color), sq);
      if (!att.length) continue;
      const cheapest = Math.min(...att.map(a => pos.valueAt(a)));
      const undefended = !isDefended(pos, sq, color);
      if ((p.type !== 'p' && (undefended || cheapest < VALUE[p.type])) || (p.type === 'p' && undefended && cheapest <= 3))
        out.push({ sq: sq, type: p.type, by: pos.typeAt(att.sort((a, b) => pos.valueAt(a) - pos.valueAt(b))[0]) });
    }
    return out;
  }

  // Mates in one the side NOT to move would have if it could move again
  function mateThreats(pos) {
    const nb = pos.nullMove();
    return nb ? nb.moves().filter(mv => mv.san.indexOf('#') >= 0) : [];
  }

  /*
   * Short phrases about what a move does, from the point of view of 'user'
   * (so targets read "his knight" or "your knight").
   */
  function describeMove(pos, mv, user) {
    const color = pos.turn(), them = other(color);
    const obj = (c, piece) => form(c === user ? 'your' : 'his', piece);
    const out = [];
    const b = pos.push(mv);
    if (pos.isCastling(mv)) out.push(mv.flags.indexOf('k') >= 0 ? t('castles kingside') : t('castles queenside'));
    if (pos.isEnPassant(mv)) out.push(t('takes {piece} en passant', { piece: obj(them, 'p') }));
    else if (pos.isCapture(mv)) out.push(t('takes {piece} on {square}', { piece: obj(them, pos.typeAt(mv.to)), square: mv.to }));
    if (mv.promotion) out.push(t('promotes to {piece}', { piece: form('a', mv.promotion) }));
    if (b.isCheckmate()) { out.push(t('checkmate')); return out; }
    if (b.inCheck()) out.push(t('gives check'));

    const targets = forkedTargets(b, mv.to, color).filter(s => b.typeAt(s) !== 'k' || b.inCheck());
    if (targets.length >= 2) out.push(t('forks {piece} and {other}', { piece: obj(them, b.typeAt(targets[0])), other: obj(them, b.typeAt(targets[1])) }));
    else if (targets.length === 1 && b.typeAt(targets[0]) !== 'k')
      out.push(t('attacks {piece} on {square}', { piece: obj(them, b.typeAt(targets[0])), square: targets[0] }));

    for (const [front, back] of linePairs(b, mv.to)) {
      const fp = b.get(front), bp = b.get(back);
      if (fp.color !== them || bp.color !== them) continue;
      if (fp.type !== 'p' && (bp.type === 'k' || bp.type === 'q') && VALUE[fp.type] < VALUE[bp.type])
        out.push(t('pins {piece} to {other}', { piece: obj(them, fp.type), other: form('the', bp.type) }));
      else if (bp.type !== 'p' && VALUE[fp.type] > VALUE[bp.type] && (fp.type === 'k' || fp.type === 'q'))
        out.push(t('skewers {piece} and {other}', { piece: obj(them, fp.type), other: obj(them, bp.type) }));
    }
    if (!b.inCheck() && motifDiscovered(pos, mv) && !targets.length) out.push(t('uncovers an attack'));
    if (!b.inCheck() && mateThreats(b).length) out.push(t('threatens mate ({move})', { move: local(mateThreats(b)[0].san) }));

    const type = pos.typeAt(mv.from);
    if ((type === 'n' || type === 'b') && START_MINORS[color].indexOf(mv.from) >= 0) out.push(t('develops {piece}', { piece: form('the', type) }));
    if (type === 'r' && !pos.isCapture(mv) && pos.pieces('p', color).every(p => file(p) !== file(mv.to)) &&
      pos.pieces('p', color).some(p => file(p) === file(mv.from))) out.push(t('puts the rook on an open file'));
    if (type === 'p' && CENTER.indexOf(mv.to) >= 0) out.push(t('takes space in the center'));
    if (type === 'p' && isPassed(pos, mv.from, color) && relRank(mv.to, color) >= 4) out.push(t('pushes a passed pawn'));
    if (type === 'k' && !pos.isCastling(mv) && !isEndgame(pos)) out.push(t('moves the king'));
    if (type === 'q' && moveNumber(pos) <= 8 && !pos.isCapture(mv) && START_MINORS[color].some(s => pos.get(s) && pos.get(s).color === color))
      out.push(t('brings the queen out early'));

    // What it leaves behind: pieces of the mover that are now loose
    const before = new Set(enPrise(pos, color).map(e => e.sq));
    // (a capture of something at least as valuable is a trade, not a hanging piece)
    const fairTrade = pos.isCapture(mv) && !pos.isEnPassant(mv) && pos.valueAt(mv.to) >= VALUE[type];
    const loose = enPrise(b, color).filter(e => e.type !== 'p' && !before.has(e.sq) && !(e.sq === mv.to && fairTrade));
    loose.slice(0, 1).forEach(e => out.push(t('leaves {piece} on {square} hanging', { piece: obj(color, e.type), square: e.sq })));
    return out;
  }

  function sentence(san, phrases) {
    return local(san) + (phrases.length ? ': ' + phrases.join(', ') : '');
  }

  // Everything the trainer and report say about one moment, in words
  function explain(m, user) {
    const out = { played: sentence(m.played.san, describeMove(m.board, m.played, user)) };
    if (m.best && !m.sameAsBest) out.best = sentence(m.best.san, describeMove(m.board, m.best, user));
    const s = walkLine(after(m), m.pvAfter, 1)[0];
    if (s) out.reply = sentence(s.mv.san, describeMove(s.pos, s.mv, user));
    return out;
  }

  // Warnings for the side to move: what is attacked, what he threatens
  function warnings(pos) {
    const me = pos.turn(), out = [];
    if (pos.isOver()) return out;
    if (pos.inCheck()) out.push(t('You are in check.'));
    enPrise(pos, me).filter(e => e.type !== 'p').forEach(e =>
      out.push(t('{Your} on {square} is under attack by {by}.', { Your: form('Your', e.type), square: e.sq, by: form('byHis', e.by) })));
    if (!pos.inCheck()) {
      const mt = mateThreats(pos);
      if (mt.length) out.push(t('He threatens mate with {move}.', { move: local(mt[0].san) }));
    }
    return out;
  }

  /*
   * Verdict for a moment: 'best', 'good', 'inaccuracy' or 'mistake'.
   * In the first 10 moves the limits are wider: small evaluation shifts
   * there weigh heavily in the winning-chance formula.
   */
  function verdict(m) {
    if (m.sameAsBest) return 'best';
    if (m.allowsMate) return 'mistake';
    const early = moveNumber(m.board) <= 10;
    if (m.winLoss >= (early ? 18 : 12)) return 'mistake';
    if (m.winLoss >= (early ? 10 : 6)) return 'inaccuracy';
    return 'good';
  }

  // Quick drop in winning chance for the mover, without running detectors
  function moveLoss(pos, mv, infoBefore, infoAfter) {
    const cpB = scoreCp(infoBefore.cp, infoBefore.mate);
    let cpA;
    if (!infoAfter) cpA = pos.push(mv).isCheckmate() ? 10000 : 0;
    else cpA = infoAfter.mate !== null ? scoreCp(null, -infoAfter.mate) : -infoAfter.cp;
    return winChance(cpB) - winChance(cpA);
  }

  function describe(cp, mate) {
    if (mate !== null && mate !== undefined) {
      if (mate === 0) return t('checkmate');
      return mate > 0 ? t('you mate in {n}', { n: mate }) : t('you get mated in {n}', { n: -mate });
    }
    const v = (cp >= 0 ? '+' : '') + (cp / 100).toFixed(1);
    if (cp >= 300) return t('winning') + ' (' + v + ')';
    if (cp >= 100) return t('better') + ' (' + v + ')';
    if (cp > -100) return t('about equal') + ' (' + v + ')';
    if (cp > -300) return t('worse') + ' (' + v + ')';
    return t('losing') + ' (' + v + ')';
  }

  // Longest opening line that matches the SAN list
  function findOpening(sanList, openings) {
    const played = sanList.slice(0, 24).map(s => s.replace(/[+#]/g, ''));
    let best = null;
    for (const op of openings) {
      const line = op.moves.map(s => s.replace(/[+#]/g, ''));
      if (line.length <= played.length && line.every((s, i) => s === played[i]) && (!best || line.length > best.moves.length)) best = op;
    }
    return best;
  }

  // Human readable line from a position and UCI list
  function lineSan(pos, line, n) {
    const out = [];
    walkLine(pos, line, n || 6).forEach(({ pos: p, mv }, i) => {
      const num = moveNumber(p);
      out.push(p.turn() === 'w' ? num + '.' + mv.san : (i === 0 ? num + '...' + mv.san : mv.san));
    });
    return local(out.join(' '));
  }

  // =====================================================================
  // UCI engine wrapper. transport = {post(cmd), onLine(handler)}
  // =====================================================================

  class Engine {
    constructor(transport) {
      this.t = transport;
      this.queue = Promise.resolve();
      this.listener = null;
      this.t.onLine(line => { if (this.listener) this.listener(String(line)); });
      this.ready = this.cmd('uci', l => l === 'uciok').then(() => this.isReady());
    }
    cmd(text, done) {
      return new Promise(resolve => {
        this.listener = line => { if (done(line)) { this.listener = null; resolve(line); } };
        this.t.post(text);
      });
    }
    isReady() { return this.cmd('isready', l => l === 'readyok'); }
    // Jobs run one after another
    job(fn) { const p = this.queue.then(() => this.ready).then(fn); this.queue = p.catch(() => {}); return p; }
    setOption(name, value) { return this.job(() => { this.t.post('setoption name ' + name + ' value ' + value); return this.isReady(); }); }

    // Search; returns {cp, mate, pv, best} from the side to move
    go(fen, limit) {
      return this.job(() => new Promise(resolve => {
        let last = { cp: 0, mate: null, pv: [] };
        this.listener = line => {
          if (line.startsWith('info') && line.indexOf(' pv ') > 0 && line.indexOf('multipv 2') < 0) {
            const cp = /score cp (-?\d+)/.exec(line), mt = /score mate (-?\d+)/.exec(line);
            const pv = line.split(' pv ')[1].trim().split(/\s+/);
            if (line.indexOf('lowerbound') < 0 && line.indexOf('upperbound') < 0)
              last = { cp: cp ? +cp[1] : 0, mate: mt ? +mt[1] : null, pv: pv };
          } else if (line.startsWith('bestmove')) {
            this.listener = null;
            const bm = line.split(/\s+/)[1];
            if (!last.pv.length || last.pv[0] !== bm) last.pv = bm && bm !== '(none)' ? [bm] : [];
            last.best = bm;
            resolve(last);
          }
        };
        this.t.post('position fen ' + fen);
        this.t.post('go ' + limit);
      }));
    }
    analyse(fen, depth) { return this.go(fen, 'depth ' + depth); }
    play(fen, movetime, skill) {
      return this.setOption('Skill Level', skill).then(() => this.go(fen, 'movetime ' + movetime));
    }
    newGame() { return this.job(() => { this.t.post('ucinewgame'); return this.isReady(); }); }
  }

  root.Coach = {
    Pos, playLine, walkLine, buildMoment, moveLoss, runDetectors, verdict, describeMove, explain, warnings, sentence, NAME, findOpening, describe, lineSan,
    isEndgame, endgameType, moveNumber, moveLabel, winChance, uciOf, Engine, ALL_IDS, extend,
    file, rank, sqName, SQUARES,
  };
})(typeof window !== 'undefined' ? window : globalThis);
