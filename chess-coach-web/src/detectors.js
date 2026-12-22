/*
 * detectors.js - the second set of rules the coach can recognise. Load after coach.js.
 *
 * Every detector looks at one mistake (a moment, see buildMoment in coach.js):
 *   m.board   position before the move       m.played  the move that was played
 *   m.best    the better move                m.color   who played it
 *   m.pvAfter his best line after my move    m.pvBest  the better line
 * and answers: is this rule the lesson here? The ids are those of rules.json.
 *
 * Most detectors compare what was played with what was better, so a rule only
 * shows up when it explains the difference.
 */
(function (root) {
  'use strict';
  if (!root.Coach && typeof require !== 'undefined') require('./coach.js');

  root.Coach.extend(h => {
    const { VALUE, ROOK_DIRS, BISHOP_DIRS, START_MINORS, T, E, file, rank, sqName, onBoard, other, distance, relRank,
      isLight, uciOf, playLine, walkLine, isDefended, queensOnBoard, material, nonPawnMaterial, isEndgame, endgameType,
      isPassed, centerDistance, forkedTargets, kingHasAir, linePairs, motifFork, motifSkewer, motifPin, motifDiscovered,
      after, afterBest, hasBest, features, enPrise, mateThreats, moveNumber } = h;

    // ===================================================================
    // Helpers
    // ===================================================================

    const once = (m, key, make) => (key in m ? m[key] : (m[key] = make()));
    const opp = m => other(m.color);
    const playedType = m => m.board.typeAt(m.played.from);
    const bestType = m => m.board.typeAt(m.best.from);
    const captures = (m, mv) => m.board.isCapture(mv);
    const checks = (m, mv) => once(m, '_chk' + uciOf(mv), () => m.board.givesCheck(mv));
    // His best line after my move, and the better line (step 0 = the better move itself)
    const his = m => once(m, '_his', () => walkLine(after(m), m.pvAfter, 6));
    const line = m => once(m, '_line', () => walkLine(m.board, m.pvBest, 9));
    const opening = (m, n) => moveNumber(m.board) <= n && !isEndgame(m.board);
    const middlegame = m => !isEndgame(m.board);
    const loss = m => m.cpBefore - m.cpAfter;
    const up = color => (color === 'w' ? 1 : -1);
    const step = (sq, df, dr) => (onBoard(file(sq) + df, rank(sq) + dr) ? sqName(file(sq) + df, rank(sq) + dr) : null);
    const around = sq => ROOK_DIRS.concat(BISHOP_DIRS).map(([df, dr]) => step(sq, df, dr)).filter(Boolean);
    const wing = sq => (file(sq) <= 2 ? 'q' : file(sq) >= 5 ? 'k' : 'c');
    const undeveloped = (pos, color) => START_MINORS[color].filter(s => {
      const p = pos.get(s); return p && p.color === color && (p.type === 'n' || p.type === 'b');
    }).length;
    const developsMinor = (m, mv) => START_MINORS[m.color].indexOf(mv.from) >= 0 && 'nb'.indexOf(m.board.typeAt(mv.from)) >= 0;
    const mobility = (pos, sq) => pos.attacks(sq).filter(s => pos.colorAt(s) !== pos.colorAt(sq)).length;
    const pawnGuards = (pos, color, sq) => pos.attackers(color, sq).some(a => pos.typeAt(a) === 'p');
    // Can a pawn of this color ever attack the square?
    const pawnCanReach = (pos, color, sq) => pos.pieces('p', color).some(p => Math.abs(file(p) - file(sq)) === 1 &&
      (color === 'w' ? rank(p) < rank(sq) : rank(p) > rank(sq)));
    const castledShort = (pos, color) => { const k = pos.king(color); return file(k) >= 6 && relRank(k, color) === 0; };
    const castledLong = (pos, color) => { const k = pos.king(color); return file(k) <= 2 && relRank(k, color) === 0; };
    const kingZone = (pos, color) => [pos.king(color)].concat(around(pos.king(color)));
    // Pieces (no pawns, no king) of 'by' that hit a square around the king of 'color'
    const kingAttackers = (pos, color) => {
      const zone = kingZone(pos, color), set = new Set();
      zone.forEach(s => pos.attackers(other(color), s).forEach(a => { if ('pk'.indexOf(pos.typeAt(a)) < 0) set.add(a); }));
      return [...set];
    };
    const shield = (pos, color) => {
      const k = pos.king(color);
      return pos.pieces('p', color).filter(p => Math.abs(file(p) - file(k)) <= 1 &&
        (rank(p) - rank(k)) * up(color) >= 1 && (rank(p) - rank(k)) * up(color) <= 2).length;
    };
    // Pieces of his that are really in danger in this position
    const targets = (pos, color) => enPrise(pos, color).filter(e => e.type !== 'p').map(e => e.sq);
    // New targets that a move creates (not counting what was already in danger)
    const newTargets = (m, mv) => once(m, '_nt' + uciOf(mv), () => {
      const was = targets(m.board, opp(m));
      return targets(m.board.push(mv), opp(m)).filter(s => was.indexOf(s) < 0);
    });
    const makesThreat = (m, mv) => checks(m, mv) || newTargets(m, mv).length > 0 || mateThreats(m.board.push(mv)).length > 0;
    // My pieces that were already in danger before my move
    const inDanger = m => once(m, '_danger', () => targets(m.board, m.color));
    const equalTrade = (pos, mv) => {
      if (!pos.isCapture(mv) || pos.isEnPassant(mv)) return false;
      const a = pos.typeAt(mv.from), v = pos.typeAt(mv.to);
      return v !== 'p' && a !== 'k' && VALUE[a] === VALUE[v] && isDefended(pos, mv.to, other(pos.turn()));
    };
    // The better move gives something up: he can take the piece and it was worth more than what I took
    const sacrifices = m => {
      const s = line(m)[1];
      if (!s || s.mv.to !== m.best.to || !s.pos.isCapture(s.mv)) return false;
      let got = captures(m, m.best) ? m.board.valueAt(m.best.to) : 0;
      const back = line(m)[2];                    // and what I take back on the same square
      if (back && back.mv.to === m.best.to) got += back.pos.valueAt(back.mv.to);
      return VALUE[bestType(m)] > got && bestType(m) !== 'p';
    };
    // The better move stays on the board: he can't simply take the piece
    const holds = m => { const s = line(m)[1]; return !s || s.mv.to !== m.best.to; };
    const slideLine = (pos, from, to) => {      // squares strictly between, null when not on one line
      const df = file(to) - file(from), dr = rank(to) - rank(from);
      if ((df && dr && Math.abs(df) !== Math.abs(dr)) || (!df && !dr)) return null;
      const out = [];
      for (let i = 1; i < Math.max(Math.abs(df), Math.abs(dr)); i++) out.push(step(from, Math.sign(df) * i, Math.sign(dr) * i));
      return out;
    };
    const mateLine = (pos, uci) => {            // the final position when this line is mate, with the mating move
      const tb = playLine(pos, uci, 11);
      return tb.isCheckmate() ? tb : null;
    };

    // ---- pawns ----
    const pawnsOf = (pos, color) => pos.pieces('p', color);
    const isIsolated = (pos, sq, color) => !pawnsOf(pos, color).some(p => Math.abs(file(p) - file(sq)) === 1);
    const isolated = (pos, color) => pawnsOf(pos, color).filter(p => isIsolated(pos, p, color));
    const doubled = (pos, color) => { const f = pawnsOf(pos, color).map(file); return f.length - new Set(f).size; };
    const islands = (pos, color) => {
      const f = new Set(pawnsOf(pos, color).map(file)); let n = 0;
      f.forEach(x => { if (!f.has(x - 1)) n++; });
      return n;
    };
    // No neighbor beside or behind it, and the square in front is guarded by his pawn
    const backward = (pos, color) => pawnsOf(pos, color).filter(p => {
      if (isIsolated(pos, p, color) || relRank(p, color) > 3) return false;
      const front = step(p, 0, up(color));
      const support = pawnsOf(pos, color).some(q => Math.abs(file(q) - file(p)) === 1 && relRank(q, color) <= relRank(p, color));
      return !support && front && pawnGuards(pos, other(color), front) &&
        !pawnsOf(pos, other(color)).some(q => file(q) === file(p));
    });
    const passers = (pos, color) => pawnsOf(pos, color).filter(p => isPassed(pos, p, color));
    const connectedPassers = (pos, color) => {
      const list = passers(pos, color);
      return list.filter(p => list.some(q => Math.abs(file(p) - file(q)) === 1 && Math.abs(rank(p) - rank(q)) <= 1));
    };
    const isOutside = (pos, sq, color) => pos.pieceList().filter(([s, p]) => p.type === 'p' && s !== sq)
      .every(([s]) => Math.abs(file(s) - file(sq)) >= 3);
    // Pawns that stand still because a pawn is in front of them, on the color of the bishop
    const badBishop = (pos, color) => {
      const b = pos.pieces('b', color);
      if (b.length !== 1) return 0;
      return pawnsOf(pos, color).filter(p => {
        const front = step(p, 0, up(color));
        return isLight(p) === isLight(b[0]) && file(p) >= 2 && file(p) <= 5 && front && pos.typeAt(front) === 'p';
      }).length;
    };
    const blockedPawns = pos => pawnsOf(pos, 'w').filter(p => { const f = step(p, 0, 1); return f && pos.typeAt(f) === 'p' && pos.colorAt(f) === 'b'; }).length;
    const bothWings = (pos, color) => { const w = pawnsOf(pos, color).map(wing); return w.indexOf('q') >= 0 && w.indexOf('k') >= 0; };
    // Two plies further: my move and his reply, so that a recapture is included
    const settled = m => once(m, '_set', () => [playLine(after(m), m.pvAfter, 2), playLine(m.board, m.pvBest, 3)]);
    const pawnWorse = (m, count) => {
      if (!hasBest(m)) return false;
      const was = count(m.board, m.color), [p, b] = settled(m);
      // still there two moves later, so not just halfway an exchange
      return count(p, m.color) > was && count(b, m.color) <= was &&
        count(playLine(after(m), m.pvAfter, 4), m.color) > was && count(playLine(m.board, m.pvBest, 5), m.color) <= was;
    };
    const centerClosed = pos => {
      const at = (sq, t, c) => pos.typeAt(sq) === t && pos.colorAt(sq) === c;
      if (at('e5', 'p', 'w') && at('e6', 'p', 'b') && at('d4', 'p', 'w') && at('d5', 'p', 'b')) return { w: 'k', b: 'q' };
      if (at('d5', 'p', 'w') && at('d6', 'p', 'b') && at('e4', 'p', 'w') && at('e5', 'p', 'b')) return { w: 'q', b: 'k' };
      return null;
    };

    // ---- files ----
    const openFile = (pos, f) => !pos.pieceList().some(([s, p]) => p.type === 'p' && file(s) === f);
    const halfOpen = (pos, f, color) => !openFile(pos, f) && !pawnsOf(pos, color).some(p => file(p) === f);
    const sameFilePartner = (pos, sq, types) => pos.pieceList().find(([s, p]) => s !== sq && p.color === pos.colorAt(sq) &&
      types.indexOf(p.type) >= 0 && file(s) === file(sq) && (slideLine(pos, sq, s) || []).every(x => !pos.get(x)));
    const rooksConnected = (pos, color) => {
      const r = pos.pieces('r', color);
      return r.length === 2 && rank(r[0]) === rank(r[1]) && relRank(r[0], color) === 0 && slideLine(pos, r[0], r[1]).every(s => !pos.get(s));
    };

    // ---- material that changes hands in a line: { q: -1, r: +1 } seen from my side ----
    const balance = (from, to, color) => {
      const out = {};
      for (const t of 'pnbrq') {
        out[t] = (to.pieces(t, color).length - from.pieces(t, color).length) - (to.pieces(t, other(color)).length - from.pieces(t, other(color)).length);
      }
      out.minor = out.n + out.b;
      return out;
    };
    const swap = m => once(m, '_swap', () => {
      // first quiet moment in the line
      let p = after(m), i = 0;
      const steps = his(m);
      while (i < steps.length && (steps[i].pos.isCapture(steps[i].mv) || i < 1)) { p = steps[i].pos.push(steps[i].mv); i++; }
      return balance(m.board, p, m.color);
    });

    // ===================================================================
    // Tactics and safety
    // ===================================================================

    const tactical = {
      // ---- missed mates ----
      queen_sacrifice_for_mate: m => T.missed_mate(m) && line(m).some(({ pos, mv }, i) => {
        const reply = line(m)[i + 1];
        return i % 2 === 0 && pos.typeAt(mv.from) === 'q' && reply && reply.mv.to === mv.to;
      }),
      back_rank_mate: m => {
        if (!T.missed_mate(m)) return false;
        const tb = mateLine(m.board, m.pvBest);
        if (!tb || 'qr'.indexOf(tb.typeAt(tb.last.to)) < 0) return false;
        const k = tb.king(opp(m));
        return relRank(k, opp(m)) === 0 && relRank(tb.last.to, opp(m)) === 0;
      },
      mate_on_g7_g2_with_queen_and_bishop: m => {
        const pattern = (tb, by) => {
          if (!tb || tb.turn() === by || tb.typeAt(tb.last.to) !== 'q') return false;
          const sq = tb.last.to;
          return sq === (by === 'w' ? 'g7' : 'g2') && tb.attackers(by, sq).some(a => tb.typeAt(a) === 'b');
        };
        if (T.missed_mate(m)) return pattern(mateLine(m.board, m.pvBest), m.color);
        return m.mateAfter !== null && m.mateAfter < 0 && pattern(mateLine(after(m), m.pvAfter), opp(m));
      },
      mating_net_with_few_pieces: m => T.missed_mate(m) && m.mateBefore >= 2 && nonPawnMaterial(m.board, opp(m)) > 0 &&
        m.board.pieceList().filter(([, p]) => p.color === m.color && 'nbrq'.indexOf(p.type) >= 0).length <= 2,

      // ---- the better move was a tactic ----
      underpromotion: m => {
        if (!hasBest(m) || !m.best.promotion || m.best.promotion === 'q') return false;
        if (m.best.promotion === 'n') return true;
        const queen = m.board.moves().find(x => x.from === m.best.from && x.to === m.best.to && x.promotion === 'q');
        return !!queen && m.board.push(queen).isStalemate();
      },
      windmill: m => {
        // discovered check, check, discovered check, all with the same piece
        const l = line(m), direct = s => { const b = s.pos.push(s.mv); return b.attacks(s.mv.to).indexOf(b.king(opp(m))) >= 0; };
        if (!hasBest(m) || l.length < 5 || [0, 2, 4].some(i => !l[i].pos.givesCheck(l[i].mv))) return false;
        return l[2].mv.from === l[0].mv.to && l[4].mv.from === l[2].mv.to && !direct(l[0]) && direct(l[2]) && !direct(l[4]);
      },
      discovered_check: m => hasBest(m) && checks(m, m.best) && !m.board.isCastling(m.best) && !m.best.promotion &&
        afterBest(m).attackers(m.color, afterBest(m).king(opp(m))).every(a => a !== m.best.to),
      decoy: m => {
        if (!hasBest(m) || !sacrifices(m)) return false;
        const [, reply, next] = line(m);
        if (!next || 'kq'.indexOf(reply.pos.typeAt(reply.mv.from)) < 0) return false;
        const b = next.pos.push(next.mv);
        return b.isCheckmate() || motifSkewer(next.pos, next.mv) || motifDiscovered(next.pos, next.mv) ||
          (motifFork(next.pos, next.mv) && forkedTargets(b, next.mv.to, m.color).indexOf(reply.mv.to) >= 0);
      },
      // His defender was drawn away, and what it guarded falls
      deflection: m => {
        if (!hasBest(m) || !(sacrifices(m) || checks(m, m.best))) return false;
        const [, reply, next] = line(m);
        if (!next || !next.pos.isCapture(next.mv) || next.mv.to === reply.mv.to || next.pos.typeAt(next.mv.to) === 'p') return false;
        return m.board.attacks(reply.mv.from).indexOf(next.mv.to) >= 0 &&
          !isDefended(next.pos, next.mv.to, opp(m));
      },
      overloaded_piece: m => {
        if (!hasBest(m) || !captures(m, m.best) || sacrifices(m)) return false;
        const [, reply, next] = line(m);
        if (!next || reply.mv.to !== m.best.to || !next.pos.isCapture(next.mv) || next.mv.to === reply.mv.to) return false;
        return next.pos.typeAt(next.mv.to) !== 'p' && m.board.attacks(reply.mv.from).indexOf(next.mv.to) >= 0 &&
          !isDefended(next.pos, next.mv.to, opp(m));
      },
      interference: m => {
        if (!hasBest(m)) return false;
        const b = afterBest(m), [, , next] = line(m);
        if (!next || !next.pos.isCapture(next.mv)) return false;
        return m.board.pieceList().some(([s, p]) => {
          if (p.color !== opp(m) || 'rbq'.indexOf(p.type) < 0 || !b.get(s)) return false;
          return m.board.attacks(s).indexOf(next.mv.to) >= 0 && b.attacks(s).indexOf(next.mv.to) < 0 &&
            (slideLine(b, s, next.mv.to) || []).indexOf(m.best.to) >= 0 && b.colorAt(next.mv.to) === opp(m) && b.typeAt(next.mv.to) !== 'p';
        });
      },
      // A piece of mine was lost anyway, and it could still take something
      desperado: m => {
        if (!hasBest(m) || !captures(m, m.best) || inDanger(m).indexOf(m.best.from) < 0 || !sacrifices(m)) return false;
        return his(m).slice(0, 1).some(s => s.mv.to === m.best.from);
      },
      x_ray: m => {
        if (!hasBest(m) || !captures(m, m.best)) return false;
        const [, reply, next] = line(m);
        if (!next || reply.mv.to !== m.best.to || next.mv.to !== m.best.to || 'rqb'.indexOf(m.board.typeAt(next.mv.from)) < 0) return false;
        const between = (slideLine(m.board, next.mv.from, m.best.to) || []).filter(s => m.board.get(s));
        return between.length === 1 && m.board.colorAt(between[0]) === opp(m);
      },
      clearance: m => {
        if (!hasBest(m) || !sacrifices(m)) return false;
        const next = line(m)[2];
        if (!next || next.mv.from === m.best.to || m.board.get(next.mv.from) === null) return false;
        const path = [next.mv.to].concat('rqb'.indexOf(next.pos.typeAt(next.mv.from)) >= 0 ? slideLine(next.pos, next.mv.from, next.mv.to) || [] : []);
        return path.indexOf(m.best.from) >= 0;
      },
      pawn_fork: m => hasBest(m) && bestType(m) === 'p' && holds(m) && motifFork(m.board, m.best),
      knight_fork: m => hasBest(m) && bestType(m) === 'n' && holds(m) && motifFork(m.board, m.best),
      queen_fork: m => hasBest(m) && bestType(m) === 'q' && holds(m) && motifFork(m.board, m.best),
      relative_pin: m => {
        if (!hasBest(m) || !holds(m) || !motifPin(m.board, m.best)) return false;
        const b = afterBest(m);
        return !linePairs(b, m.best.to).some(([f, k]) => b.colorAt(f) === opp(m) && b.colorAt(k) === opp(m) && b.typeAt(k) === 'k');
      },
      stalemate_trick: m => m.cpAfter <= -300 && Math.abs(m.cpBefore) <= 60 && hasBest(m) &&
        line(m).some(({ pos, mv }, i) => i % 2 === 1 && pos.push(mv).isStalemate()),

      // ---- attacking his king ----
      opening_the_h_file: m => {
        if (!hasBest(m) || !middlegame(m) || !castledShort(m.board, opp(m))) return false;
        const rook = m.board.pieces('r', m.color).some(r => file(r) === 7);
        if (!rook) return false;
        return (bestType(m) === 'p' && file(m.best.from) === 7 && relRank(m.best.to, m.color) >= 3) || (file(m.best.to) === 7 && captures(m, m.best) && sacrifices(m));
      },
      pawn_storm_with_opposite_castling: m => {
        if (!hasBest(m) || !middlegame(m) || !queensOnBoard(m.board) || bestType(m) !== 'p' || captures(m, m.best)) return false;
        const b = m.board, long = castledLong(b, m.color) && castledShort(b, opp(m)), short = castledShort(b, m.color) && castledLong(b, opp(m));
        if (!long && !short) return false;
        if (playedType(m) === 'p' && wing(m.played.to) === wing(m.best.to)) return false;
        return long ? file(m.best.to) >= 5 : file(m.best.to) <= 2;
      },
      queen_and_bishop_battery: m => {
        if (!hasBest(m) || !castledShort(m.board, opp(m)) || 'qb'.indexOf(bestType(m)) < 0) return false;
        const target = m.color === 'w' ? 'h7' : 'h2';
        const battery = pos => pos.pieces('b', m.color).concat(pos.pieces('q', m.color)).filter(s => {
          const l = slideLine(pos, s, target);
          return l && file(s) !== 7 && rank(s) !== rank(target) && l.every(x => !pos.get(x) || (pos.colorAt(x) === m.color && 'qb'.indexOf(pos.typeAt(x)) >= 0));
        }).length >= 2;
        return battery(afterBest(m)) && !battery(m.board) && !battery(after(m));
      },
      long_diagonal_attack: m => {
        if (!hasBest(m) || !middlegame(m) || !castledShort(m.board, opp(m)) || checks(m, m.best)) return false;
        const g = m.color === 'w' ? 'g7' : 'g2', diag = m.color === 'w' ? ['a1', 'b2', 'c3', 'd4', 'e5', 'f6'] : ['a8', 'b7', 'c6', 'd5', 'e4', 'f3'];
        const hits = pos => diag.some(s => pos.colorAt(s) === m.color && pos.typeAt(s) === 'b' && pos.attacks(s).indexOf(g) >= 0);
        return hits(afterBest(m)) && !hits(m.board) && !hits(after(m)) && kingAttackers(afterBest(m), opp(m)).length >= 2;
      },
      weak_dark_or_light_squares_around_the_king: m => {
        if (!hasBest(m) || !middlegame(m) || 'qn'.indexOf(bestType(m)) < 0) return false;
        const pos = m.board, k = pos.king(opp(m)), home = opp(m) === 'w' ? 'g2' : 'g7';
        if (!castledShort(pos, opp(m)) || pos.typeAt(home) === 'p' || pos.typeAt(home) === 'b') return false;
        if (pos.pieces('b', opp(m)).some(b => isLight(b) === isLight(home))) return false;
        return isLight(m.best.to) === isLight(home) && distance(m.best.to, k) <= 2 && !captures(m, m.best);
      },
      bring_another_piece_before_checking: m => {
        if (!T.pointless_check(m) || T.missed_mate(m) || shield(m.board, opp(m)) > 1) return false;
        return kingAttackers(afterBest(m), opp(m)).length > kingAttackers(m.board, opp(m)).length;
      },
      attack_the_unprotected_king: m => {
        if (!hasBest(m) || !middlegame(m) || !m.board.pieces('q', m.color).length || shield(m.board, opp(m)) > 0) return false;
        if (loss(m) < 150 || captures(m, m.best) || makesNothing(m)) return false;
        return kingAttackers(afterBest(m), opp(m)).length >= 2 && (checks(m, m.best) || kingAttackers(afterBest(m), opp(m)).length > kingAttackers(after(m), opp(m)).length);
      },
      rook_on_the_seventh: m => hasBest(m) && middlegame(m) && bestType(m) === 'r' && relRank(m.best.to, m.color) === 6 &&
        relRank(m.best.from, m.color) !== 6 && !(playedType(m) === 'r' && relRank(m.played.to, m.color) === 6),

      // ---- winning material ----
      hanging_piece_after_a_capture: m => {
        // I captured with a piece that was guarding something else
        if (!captures(m, m.played)) return false;
        const s = his(m)[0];
        if (!s || !s.pos.isCapture(s.mv) || s.mv.to === m.played.to || s.pos.typeAt(s.mv.to) === 'p') return false;
        return inDanger(m).indexOf(s.mv.to) < 0 && m.board.attacks(m.played.from).indexOf(s.mv.to) >= 0 && !isDefended(s.pos, s.mv.to, m.color);
      },
      re_check_after_his_move: m => {
        // The piece he just moved could be taken
        if (!hasBest(m) || !m.board.last || !captures(m, m.best) || m.best.to !== m.board.last.to || m.board.last.captured) return false;
        return m.board.typeAt(m.best.to) !== 'p' && T.missed_free_material(m);
      },
      defended_once_attacked_twice: m => {
        if (!hasBest(m) || captures(m, m.best) || checks(m, m.best)) return false;
        const b = afterBest(m), next = line(m)[2];
        if (!next || !next.pos.isCapture(next.mv) || b.typeAt(next.mv.to) === 'p' || !b.get(next.mv.to)) return false;
        const sq = next.mv.to, a0 = m.board.attackers(m.color, sq).length, a1 = b.attackers(m.color, sq).length, d = b.attackers(opp(m), sq).length;
        return a1 > a0 && a0 >= 1 && d >= 1 && a1 > d;
      },
      look_for_a_second_threat: m => hasBest(m) && !captures(m, m.best) && !motifFork(m.board, m.best) &&
        newTargets(m, m.best).length + (checks(m, m.best) ? 0 : Math.min(1, mateThreats(afterBest(m)).length)) >= 2,
      battery_on_a_file: m => {
        if (!hasBest(m) || 'qr'.indexOf(bestType(m)) < 0 || captures(m, m.best)) return false;
        const b = afterBest(m);
        if (halfOpen(b, file(m.best.to), m.color) === false && openFile(b, file(m.best.to)) === false) return false;
        return !!sameFilePartner(b, m.best.to, bestType(m) === 'q' ? 'r' : 'q') && !sameFilePartner(m.board, m.best.from, 'qr');
      },

      // ---- what my move allowed ----
      watch_f7_and_f2: m => {
        const sq = m.color === 'w' ? 'f2' : 'f7';
        return opening(m, 15) && m.board.typeAt(sq) === 'p' && distance(m.board.king(m.color), sq) === 1 &&
          his(m).slice(0, 3).some((s, i) => i % 2 === 0 && s.mv.to === sq && s.pos.isCapture(s.mv));
      },
      respond_to_center_pawns_in_front_of_your_pieces: m => {
        if (!opening(m, 15)) return false;
        const hit = m.board.pieces('n', m.color).concat(m.board.pieces('b', m.color)).filter(s =>
          m.board.attackers(opp(m), s).some(a => m.board.typeAt(a) === 'p' && file(a) >= 2 && file(a) <= 5));
        return hit.length > 0 && hit.indexOf(m.played.from) < 0 && his(m).slice(0, 1).some(s => hit.indexOf(s.mv.to) >= 0);
      },
      check_his_last_move_for_a_threat: m => {
        const last = m.board.last;
        if (!last || !T.ignored_threat(m)) return false;
        return his(m).slice(0, 1).some(s => s.pos.isCapture(s.mv) && s.mv.from === last.to);
      },
      avoid_self_pins: m => 'pk'.indexOf(playedType(m)) < 0 && after(m).isPinned(m.color, m.played.to) &&
        !m.board.isPinned(m.color, m.played.from) && !m.board.inCheck() && his(m).slice(0, 3).some((s, i) => i % 2 === 0 && s.mv.to === m.played.to),
      avoid_pieces_on_the_same_line_as_your_king: m => {
        const s = his(m)[0];
        if (!s || 'qr'.indexOf(playedType(m)) < 0 || 'rbq'.indexOf(s.pos.typeAt(s.mv.from)) < 0) return false;
        const b = s.pos.push(s.mv);
        return linePairs(b, s.mv.to).some(([f, k]) => (f === m.played.to && k === b.king(m.color)) || (k === m.played.to && f === b.king(m.color)));
      },
      watch_the_long_diagonals: m => {
        const s = his(m)[0];
        if (!s || !s.pos.isCapture(s.mv) || 'bq'.indexOf(s.pos.typeAt(s.mv.from)) < 0) return false;
        return file(s.mv.from) !== file(s.mv.to) && rank(s.mv.from) !== rank(s.mv.to) && distance(s.mv.from, s.mv.to) >= 4;
      },
      keep_pieces_protected: m => {
        const s = his(m)[0];
        if (!s || !motifFork(s.pos, s.mv)) return false;
        const b = s.pos.push(s.mv);
        return forkedTargets(b, s.mv.to, opp(m)).some(t => b.typeAt(t) !== 'k' && !isDefended(b, t, m.color));
      },
      beware_of_his_queen_in_your_camp: m => {
        const q = m.board.pieces('q', opp(m))[0], s = his(m)[0];
        if (!q || !s || !hasBest(m) || !middlegame(m) || relRank(q, m.color) > 2 || s.mv.from !== q) return false;
        return afterBest(m).attackers(m.color, q).length > 0 || m.best.to === q;
      },
      don_t_open_lines_toward_your_own_king: m => {
        if (!middlegame(m) || playedType(m) !== 'p' || !hasBest(m)) return false;
        const b = after(m), zone = kingZone(b, m.color);
        const hits = pos => pos.pieceList().filter(([s, p]) => p.color === opp(m) && 'rbq'.indexOf(p.type) >= 0 &&
          pos.attacks(s).some(x => zone.indexOf(x) >= 0)).map(([s]) => s);
        const was = hits(m.board), now = hits(b).filter(s => was.indexOf(s) < 0);
        return now.length > 0 && his(m).slice(0, 3).some((s, i) => i % 2 === 0 && now.indexOf(s.mv.from) >= 0);
      },
      defend_with_the_king_in_the_endgame_only: m => middlegame(m) && !captures(m, m.played) && queensOnBoard(m.board) && playedType(m) === 'k' &&
        !m.board.isCastling(m.played) && !m.board.inCheck() && relRank(m.played.to, m.color) >= (shield(after(m), m.color) ? 2 : 1) &&
        relRank(m.played.to, m.color) > relRank(m.played.from, m.color) && hasBest(m) && bestType(m) !== 'k',
      don_t_push_pawns_that_defend_squares: m => {
        if (playedType(m) !== 'p' || captures(m, m.played)) return false;
        const guarded = m.board.attacks(m.played.from), s = his(m)[0];
        return !!s && guarded.indexOf(s.mv.to) >= 0 && 'pk'.indexOf(s.pos.typeAt(s.mv.from)) < 0 && !pawnGuards(s.pos, m.color, s.mv.to);
      },
      knights_need_support: m => {
        if (playedType(m) !== 'n' || relRank(m.played.to, m.color) < 3 || pawnGuards(after(m), m.color, m.played.to)) return false;
        const s = his(m)[0];
        return !!s && s.pos.typeAt(s.mv.from) === 'p' && s.pos.push(s.mv).attacks(s.mv.to).indexOf(m.played.to) >= 0;
      },
      centralize_the_queen_carefully: m => {
        const s = his(m)[0];
        if (!s || playedType(m) !== 'q' || centerDistance(m.played.to) > 1 || opening(m, 8) || s.pos.isCapture(s.mv)) return false;
        const b = s.pos.push(s.mv);
        return 'nbp'.indexOf(b.typeAt(s.mv.to)) >= 0 && b.attacks(s.mv.to).indexOf(m.played.to) >= 0;
      },
      queen_needs_company: m => {
        // A lonely queen check
        if (playedType(m) !== 'q' || captures(m, m.played) || !checks(m, m.played) || !hasBest(m) || bestType(m) === 'q') return false;
        return relRank(m.played.to, m.color) >= 3 && kingAttackers(after(m), opp(m)).length <= 1;
      },
      don_t_attack_with_only_the_queen: m => {
        const s = his(m)[0];
        if (!s || playedType(m) !== 'q' || captures(m, m.played) || checks(m, m.played) || !middlegame(m) || relRank(m.played.to, m.color) < 4) return false;
        const b = s.pos.push(s.mv);
        return kingAttackers(after(m), opp(m)).length <= 1 && 'nbrp'.indexOf(b.typeAt(s.mv.to)) >= 0 && b.attacks(s.mv.to).indexOf(m.played.to) >= 0;
      },

      // ---- defending ----
      answer_threats_with_tempo: m => {
        if (!hasBest(m) || !inDanger(m).length || inDanger(m).indexOf(m.best.from) < 0 || captures(m, m.best)) return false;
        return makesThreat(m, m.best) && !makesThreat(m, m.played);
      },
      counterattack_instead_of_passive_defense: m => {
        if (!hasBest(m) || !inDanger(m).length || inDanger(m).indexOf(m.best.from) >= 0 || captures(m, m.best)) return false;
        if (targets(afterBest(m), m.color).length === 0) return false;       // it simply defends
        return makesThreat(m, m.best) && !makesThreat(m, m.played);
      },
      trade_attacking_pieces_when_defending: m => {
        if (!hasBest(m) || !middlegame(m) || !equalTrade(m.board, m.best) || equalTrade(m.board, m.played)) return false;
        const att = kingAttackers(m.board, m.color);
        return att.length >= 2 && att.indexOf(m.best.to) >= 0 && kingAttackers(m.board, opp(m)).length < att.length;
      },
      know_when_to_give_material_back: m => hasBest(m) && middlegame(m) && sacrifices(m) && m.cpBefore >= -100 &&
        material(m.board, m.color) - material(m.board, opp(m)) >= 2 && kingAttackers(m.board, m.color).length >= 2 &&
        !checks(m, m.best),
      defend_weaknesses_before_they_are_attacked: m => {
        const s = his(m)[2];
        if (!s || !hasBest(m) || !s.pos.isCapture(s.mv) || s.pos.typeAt(s.mv.to) !== 'p' || captures(m, m.played)) return false;
        const sq = s.mv.to, pawn = m.board.get(sq);
        if (!pawn || pawn.color !== m.color || m.board.attackers(opp(m), sq).length || isDefended(s.pos, sq, m.color)) return false;
        return afterBest(m).attackers(m.color, sq).length > after(m).attackers(m.color, sq).length;
      },

      // ---- exchanges that change the balance ----
      two_rooks_vs_queen: m => { const s = swap(m); return Math.abs(s.q) === 1 && s.r === -2 * s.q && s.minor === 0; },
      queen_vs_rook_and_minor: m => { const s = swap(m); return Math.abs(s.q) === 1 && s.r === -s.q && s.minor === -s.q; },
      three_minors_vs_queen: m => { const s = swap(m); return Math.abs(s.q) === 1 && s.r === 0 && s.minor === -3 * s.q; },
      rook_vs_minor_piece: m => { const s = swap(m); return s.q === 0 && s.r === -1 && s.minor === 1; },
      exchange_sacrifice: m => hasBest(m) && bestType(m) === 'r' && captures(m, m.best) &&
        'nb'.indexOf(m.board.typeAt(m.best.to)) >= 0 && sacrifices(m) && !checks(m, m.best) && Math.abs(m.mateBefore || 0) === 0,
      calculate_to_a_quiet_position: m => {
        // I started a series of captures and lost something along the way
        if (!captures(m, m.played)) return false;
        const s = his(m);
        if (s.length < 4 || !s.slice(0, 3).every(x => x.pos.isCapture(x.mv))) return false;
        const end = s[3].pos.isCapture(s[3].mv) ? s[3].pos.push(s[3].mv) : s[3].pos;
        const diff = p => material(p, m.color) - material(p, opp(m));
        return diff(end) < diff(m.board);
      },

      // ---- how to look, when nothing more precise fits ----
      forcing_moves_first: m => hasBest(m) && !T.missed_mate(m) && loss(m) >= 150 && line(m).length >= 5 &&
        [0, 2, 4].every(i => { const s = line(m)[i]; return s.pos.isCapture(s.mv) || s.pos.givesCheck(s.mv); }),
      checks_captures_threats: m => hasBest(m) && loss(m) >= 200 && makesThreat(m, m.best) && !makesThreat(m, m.played) && !captures(m, m.played),
      stay_alert_when_winning: m => m.cpBefore >= 300 && m.cpAfter <= 100 && m.mateBefore === null,
    };

    // The better move does nothing visible to his king
    function makesNothing(m) { return !checks(m, m.best) && !kingAttackers(afterBest(m), opp(m)).some(a => a === m.best.to); }

    // ===================================================================
    // Opening, strategy, pawns, pieces: compare my move with the better one
    // ===================================================================

    const develops = m => developsMinor(m, m.best) || m.board.isCastling(m.best);

    const positional = {
      // ---- opening ----
      don_t_grab_pawns_while_undeveloped: m => hasBest(m) && opening(m, 14) && captures(m, m.played) && playedType(m) !== 'p' &&
        m.board.typeAt(m.played.to) === 'p' && undeveloped(m.board, m.color) >= 2 && m.best.to !== m.played.to,
      don_t_bring_the_queen_out_early: m => hasBest(m) && opening(m, 9) && playedType(m) === 'q' && relRank(m.played.from, m.color) === 0 &&
        undeveloped(m.board, m.color) >= 2 && bestType(m) !== 'q' && !captures(m, m.played),
      leave_the_f_pawn_alone_early: m => hasBest(m) && opening(m, 10) && playedType(m) === 'p' && file(m.played.from) === 5 &&
        relRank(m.played.from, m.color) === 1 && file(m.board.king(m.color)) === 4,
      develop_toward_the_center: m => hasBest(m) && opening(m, 12) && developsMinor(m, m.played) && playedType(m) === 'n' && [0, 7].indexOf(file(m.played.to)) >= 0,
      don_t_block_your_center_pawns: m => {
        if (!hasBest(m) || !opening(m, 12) || playedType(m) !== 'b') return false;
        const back = step(m.played.to, 0, -up(m.color));
        return [3, 4].indexOf(file(m.played.to)) >= 0 && relRank(m.played.to, m.color) === 2 && m.board.typeAt(back) === 'p' && m.board.colorAt(back) === m.color;
      },
      don_t_trade_a_developed_piece_for_an_undeveloped_one: m => hasBest(m) && opening(m, 14) && equalTrade(m.board, m.played) &&
        START_MINORS[m.color].indexOf(m.played.from) < 0 && START_MINORS[opp(m)].indexOf(m.played.to) >= 0,
      castle_on_the_side_where_you_are_safe: m => hasBest(m) && m.board.isCastling(m.played) && m.board.isCastling(m.best),
      don_t_move_a_piece_twice: m => hasBest(m) && opening(m, 12) && 'nbq'.indexOf(playedType(m)) >= 0 && !captures(m, m.played) &&
        START_MINORS[m.color].concat(m.color === 'w' ? 'd1' : 'd8').indexOf(m.played.from) < 0 && develops(m) && inDanger(m).indexOf(m.played.from) < 0,
      develop_with_a_threat: m => hasBest(m) && opening(m, 15) && developsMinor(m, m.best) && makesThreat(m, m.best) && !makesThreat(m, m.played),
      knights_before_bishops: m => hasBest(m) && opening(m, 10) && developsMinor(m, m.played) && playedType(m) === 'b' && developsMinor(m, m.best) && bestType(m) === 'n',
      limit_pawn_moves: m => hasBest(m) && opening(m, 12) && playedType(m) === 'p' && !captures(m, m.played) &&
        [3, 4].indexOf(file(m.played.from)) < 0 && develops(m),
      open_the_position_when_ahead_in_development: m => hasBest(m) && opening(m, 20) && bestType(m) === 'p' && playedType(m) !== 'p' &&
        undeveloped(m.board, opp(m)) - undeveloped(m.board, m.color) >= 2 && file(m.best.to) >= 2 && file(m.best.to) <= 5 &&
        (captures(m, m.best) || afterBest(m).attacks(m.best.to).some(s => afterBest(m).colorAt(s) === opp(m))),
      keep_it_closed_when_behind_in_development: m => hasBest(m) && opening(m, 20) && playedType(m) === 'p' && bestType(m) !== 'p' &&
        undeveloped(m.board, m.color) - undeveloped(m.board, opp(m)) >= 2 && file(m.played.to) >= 2 && file(m.played.to) <= 5 &&
        (captures(m, m.played) || after(m).attacks(m.played.to).some(s => after(m).typeAt(s) === 'p' && after(m).colorAt(s) === opp(m))),
      connect_your_rooks: m => hasBest(m) && opening(m, 20) && rooksConnected(afterBest(m), m.color) && !rooksConnected(m.board, m.color) && !rooksConnected(after(m), m.color),

      // ---- king ----
      give_the_king_luft: m => {
        if (!hasBest(m) || bestType(m) !== 'p' || captures(m, m.best) || playedType(m) === 'p') return false;
        const k = m.board.king(m.color);
        if (file(k) === 3 || file(k) === 4) return false;
        return relRank(k, m.color) === 0 && Math.abs(file(m.best.from) - file(k)) <= 1 && relRank(m.best.from, m.color) === 1 &&
          !around(k).some(s => relRank(s, m.color) === 1 && !m.board.get(s) && !m.board.isAttackedBy(opp(m), s)) && moveNumber(m.board) >= 12;
      },
      keep_the_queens_on_when_attacking: m => hasBest(m) && middlegame(m) && equalTrade(m.board, m.played) && playedType(m) === 'q' &&
        kingAttackers(m.board, opp(m)).length >= 2 && material(m.board, m.color) <= material(m.board, opp(m)),

      // ---- trades ----
      bishops_trade_badly_for_knights_in_closed_positions: m => hasBest(m) && middlegame(m) && equalTrade(m.board, m.played) &&
        playedType(m) === 'b' && m.board.typeAt(m.played.to) === 'n' && blockedPawns(m.board) >= 3,
      isolated_queen_pawn_gives_activity: m => hasBest(m) && middlegame(m) && equalTrade(m.board, m.played) && !captures(m, m.best) &&
        isolated(m.board, m.color).some(p => file(p) === 3 && relRank(p, m.color) === 3),
      don_t_trade_when_he_is_cramped: m => hasBest(m) && middlegame(m) && equalTrade(m.board, m.played) && !captures(m, m.best) && space(m.board, m.color) - space(m.board, opp(m)) >= 5,
      bad_pieces_should_be_traded: m => hasBest(m) && equalTrade(m.board, m.best) && !equalTrade(m.board, m.played) &&
        mobility(m.board, m.best.to) - mobility(m.board, m.best.from) >= 4 && mobility(m.board, m.best.from) <= 5,
      trade_when_cramped: m => hasBest(m) && middlegame(m) && equalTrade(m.board, m.best) && !equalTrade(m.board, m.played) && space(m.board, opp(m)) - space(m.board, m.color) >= 5,
      trade_his_good_pieces_keep_your_good_pieces: m => hasBest(m) && middlegame(m) && equalTrade(m.board, m.played) && !captures(m, m.best) &&
        mobility(m.board, m.played.from) - mobility(m.board, m.played.to) >= 4,
      knight_vs_bishop: m => {
        if (!hasBest(m) || !middlegame(m) || !equalTrade(m.board, m.played) || captures(m, m.best)) return false;
        const mine = playedType(m), its = m.board.typeAt(m.played.to);
        return mine === 'b' && its === 'n' && blockedPawns(m.board) <= 1 && bothWings(m.board, m.color);
      },
      bishop_vs_knight_in_the_endgame: m => {
        if (!hasBest(m) || middlegame(m) || !equalTrade(m.board, m.played)) return false;
        return playedType(m) === 'b' && m.board.typeAt(m.played.to) === 'n' && bothWings(m.board, opp(m));
      },

      // ---- pawns: what my move did to them ----
      doubled_pawns: m => pawnWorse(m, doubled),
      isolated_pawns_are_weak_in_the_endgame: m => !middlegame(m) && pawnWorse(m, (p, c) => isolated(p, c).length),
      backward_pawns: m => pawnWorse(m, (p, c) => backward(p, c).length),
      don_t_release_tension_too_early: m => {
        if (!hasBest(m) || playedType(m) !== 'p' || !captures(m, m.played) || m.board.typeAt(m.played.to) !== 'p' || captures(m, m.best)) return false;
        const s = his(m)[0];
        return !!s && s.mv.to === m.played.to && m.board.last && m.board.last.to !== m.played.to;
      },
      fixed_pawns_on_your_bishop_s_color: m => hasBest(m) && playedType(m) === 'p' && badBishop(after(m), m.color) > badBishop(m.board, m.color) &&
        badBishop(afterBest(m), m.color) <= badBishop(m.board, m.color),
      overextended_pawns: m => {
        if (!hasBest(m) || playedType(m) !== 'p' || captures(m, m.played) || relRank(m.played.to, m.color) < 4 || isPassed(m.board, m.played.from, m.color)) return false;
        return !pawnGuards(after(m), m.color, m.played.to) && his(m).slice(0, 5).some((s, i) => i % 2 === 0 && s.mv.to === m.played.to);
      },
      pawn_chains_attack_the_base: m => {
        if (!hasBest(m) || bestType(m) !== 'p' || captures(m, m.best)) return false;
        const b = afterBest(m), t = opp(m);
        return b.attacks(m.best.to).some(s => b.typeAt(s) === 'p' && b.colorAt(s) === t && !pawnGuards(b, t, s) &&
          b.attacks(s).some(x => b.typeAt(x) === 'p' && b.colorAt(x) === t));
      },
      minority_attack: m => {
        if (!hasBest(m) || bestType(m) !== 'p' || file(m.best.from) !== 1 || captures(m, m.best) || relRank(m.best.to, m.color) < 3) return false;
        const files = c => pawnsOf(m.board, c).map(file).filter(f => f <= 2);
        return files(m.color).length === 2 && files(m.color).indexOf(2) < 0 && files(opp(m)).length === 3;
      },
      hanging_pawns: m => {
        if (!hasBest(m)) return false;
        const p = pawnsOf(m.board, opp(m)), at = f => p.filter(s => file(s) === f);
        if (at(1).length || at(4).length || at(2).length !== 1 || at(3).length !== 1 || rank(at(2)[0]) !== rank(at(3)[0])) return false;
        const hits = pos => pos.attackers(m.color, at(2)[0]).length + pos.attackers(m.color, at(3)[0]).length;
        return hits(afterBest(m)) > hits(after(m)) && hits(afterBest(m)) > hits(m.board);
      },
      central_pawn_duo: m => {
        if (!hasBest(m) || bestType(m) !== 'p' || captures(m, m.best) || !opening(m, 20)) return false;
        const r = m.color === 'w' ? '4' : '5', duo = pos => ['d', 'e'].every(f => pos.typeAt(f + r) === 'p' && pos.colorAt(f + r) === m.color);
        return duo(afterBest(m)) && !duo(m.board) && !duo(after(m));
      },
      blockade_an_isolated_pawn: m => hasBest(m) && middlegame(m) && 'nb'.indexOf(bestType(m)) >= 0 && isolated(m.board, opp(m)).some(p => m.best.to === step(p, 0, up(opp(m))) &&
        relRank(p, opp(m)) >= 2) && !captures(m, m.best),
      outside_passed_pawn: m => {
        if (!hasBest(m) || middlegame(m) || bestType(m) !== 'p' || playedType(m) === 'p') return false;
        return isPassed(m.board, m.best.from, m.color) && pawnsOf(m.board, 'w').length + pawnsOf(m.board, 'b').length >= 3 && isOutside(m.board, m.best.from, m.color);
      },
      protected_passed_pawn: m => hasBest(m) && bestType(m) === 'p' && isPassed(afterBest(m), m.best.to, m.color) &&
        !isPassed(m.board, m.best.from, m.color) && pawnGuards(afterBest(m), m.color, m.best.to),
      connected_passed_pawns: m => hasBest(m) && bestType(m) === 'p' && playedType(m) !== 'p' && connectedPassers(afterBest(m), m.color).indexOf(m.best.to) >= 0,
      create_a_passed_pawn: m => hasBest(m) && bestType(m) === 'p' && passers(settled(m)[1], m.color).length > passers(m.board, m.color).length &&
        passers(settled(m)[0], m.color).length <= passers(m.board, m.color).length,
      blockade_passed_pawns: m => hasBest(m) && !captures(m, m.best) && 'nbrk'.indexOf(bestType(m)) >= 0 && passers(m.board, opp(m)).some(p =>
        relRank(p, opp(m)) >= 3 && m.best.to === step(p, 0, up(opp(m)))),
      pawn_majority: m => {
        if (!hasBest(m) || middlegame(m) || bestType(m) !== 'p' || captures(m, m.best) || playedType(m) === 'p') return false;
        const w = file(m.best.from) <= 3 ? f => f <= 3 : f => f >= 4, n = c => pawnsOf(m.board, c).filter(p => w(file(p))).length;
        return n(m.color) > n(opp(m)) && n(opp(m)) > 0;
      },
      advance_on_the_side_the_pawns_point: m => {
        const side = centerClosed(m.board);
        return !!side && hasBest(m) && middlegame(m) && bestType(m) === 'p' && wing(m.best.to) === side[m.color] && !(playedType(m) === 'p' && wing(m.played.to) === side[m.color]);
      },
      hit_him_where_he_just_weakened: m => {
        const last = m.board.last;
        if (!last || !hasBest(m) || last.piece !== 'p' || captures(m, m.best) || 'nbrq'.indexOf(bestType(m)) < 0) return false;
        const left = [step(last.from, -1, up(opp(m))), step(last.from, 1, up(opp(m)))];
        return left.indexOf(m.best.to) >= 0 && !pawnGuards(m.board, opp(m), m.best.to);
      },

      // ---- files and rooks ----
      double_rooks_on_the_file: m => {
        if (!hasBest(m) || bestType(m) !== 'r' || captures(m, m.best)) return false;
        const f = file(m.best.to), b = afterBest(m);
        return (openFile(b, f) || halfOpen(b, f, m.color)) && !!sameFilePartner(b, m.best.to, 'r') && !sameFilePartner(m.board, m.best.from, 'r');
      },
      rook_on_the_open_file_before_minor_pieces_arrive: m => {
        if (!hasBest(m) || bestType(m) !== 'r' || !openFile(m.board, file(m.best.to)) || openFile(m.board, file(m.best.from))) return false;
        const s = his(m)[0];
        return !!s && 'rq'.indexOf(s.pos.typeAt(s.mv.from)) >= 0 && file(s.mv.to) === file(m.best.to);
      },
      half_open_files_for_rooks: m => hasBest(m) && middlegame(m) && bestType(m) === 'r' && !captures(m, m.best) &&
        halfOpen(m.board, file(m.best.to), m.color) && !halfOpen(m.board, file(m.best.from), m.color) && !openFile(m.board, file(m.best.from)) &&
        !(playedType(m) === 'r' && file(m.played.to) === file(m.best.to)),
      win_the_seventh_rank: m => hasBest(m) && middlegame(m) && !captures(m, m.best) && bestType(m) === 'q' && relRank(m.best.to, m.color) === 6 && relRank(m.best.from, m.color) !== 6 && !checks(m, m.best),
      rook_lift: m => hasBest(m) && middlegame(m) && bestType(m) === 'r' && !captures(m, m.best) && relRank(m.best.from, m.color) === 0 &&
        [2, 3].indexOf(relRank(m.best.to, m.color)) >= 0 && kingAttackers(m.board, opp(m)).length >= 1,
      activate_the_rooks_early: m => hasBest(m) && middlegame(m) && bestType(m) === 'r' && !captures(m, m.best) && relRank(m.best.from, m.color) === 0 &&
        relRank(m.best.to, m.color) === 0 && [0, 5, 7].indexOf(file(m.best.from)) >= 0 && [2, 3, 4].indexOf(file(m.best.to)) >= 0 && playedType(m) !== 'r',

      // ---- minor pieces and queen ----
      knight_on_the_sixth: m => hasBest(m) && bestType(m) === 'n' && relRank(m.best.to, m.color) === 5 && !captures(m, m.best) &&
        file(m.best.to) >= 2 && file(m.best.to) <= 5 && afterBest(m).attackers(m.color, m.best.to).length > 0,
      weak_squares: m => hasBest(m) && middlegame(m) && 'nb'.indexOf(bestType(m)) >= 0 && !captures(m, m.best) && relRank(m.best.to, m.color) >= 4 &&
        file(m.best.to) >= 1 && file(m.best.to) <= 6 && !pawnCanReach(m.board, opp(m), m.best.to),
      knight_on_the_rim: m => hasBest(m) && playedType(m) === 'n' && [0, 7].indexOf(file(m.played.to)) >= 0 && !captures(m, m.played) &&
        !(bestType(m) === 'n' && [0, 7].indexOf(file(m.best.to)) >= 0),
      good_bishop_vs_bad_bishop: m => hasBest(m) && middlegame(m) && equalTrade(m.board, m.best) && bestType(m) === 'b' && badBishop(m.board, m.color) >= 2,
      bishop_behind_pawns: m => hasBest(m) && playedType(m) === 'b' && !captures(m, m.played) && mobility(after(m), m.played.to) <= 3 &&
        mobility(m.board, m.played.from) >= 6 && inDanger(m).indexOf(m.played.from) < 0,
      bishop_on_the_long_diagonal: m => hasBest(m) && bestType(m) === 'b' && ['b2', 'g2', 'b7', 'g7'].indexOf(m.best.to) >= 0 && relRank(m.best.to, m.color) === 1 &&
        relRank(m.best.from, m.color) === 0 && !captures(m, m.best) && m.board.typeAt(step(m.best.to, 0, up(m.color))) === 'p',
      bishops_need_open_diagonals: m => {
        if (!hasBest(m) || bestType(m) === 'b') return false;
        const total = pos => pos.pieces('b', m.color).reduce((a, b) => a + mobility(pos, b), 0);
        return total(afterBest(m)) - total(after(m)) >= 5 && total(afterBest(m)) > total(m.board);
      },
      knight_reroutes_take_time: m => {
        if (!hasBest(m) || bestType(m) !== 'n' || captures(m, m.best) || inDanger(m).indexOf(m.best.from) >= 0 || opening(m, 8)) return false;
        const next = line(m)[2];
        return !!next && next.mv.from === m.best.to && !next.pos.isCapture(next.mv) && next.mv.to !== m.best.from &&
          relRank(m.best.to, m.color) <= relRank(m.best.from, m.color) && relRank(next.mv.to, m.color) > relRank(m.best.from, m.color);
      },
      when_in_doubt_centralize: m => hasBest(m) && 'nq'.indexOf(bestType(m)) >= 0 && !captures(m, m.best) && !opening(m, 10) && centerDistance(m.best.to) <= 1 &&
        centerDistance(m.best.from) - centerDistance(m.best.to) >= 1 && !(centerDistance(m.played.to) < centerDistance(m.played.from) && playedType(m) === bestType(m)),
      avoid_passive_pieces: m => hasBest(m) && 'nbrq'.indexOf(playedType(m)) >= 0 && !captures(m, m.played) && inDanger(m).indexOf(m.played.from) < 0 &&
        mobility(m.board, m.played.from) - mobility(after(m), m.played.to) >= 4 && relRank(m.played.to, m.color) <= relRank(m.played.from, m.color),
      opposite_colored_bishops_attack: m => {
        const w = m.board.pieces('b', 'w'), b = m.board.pieces('b', 'b');
        if (!hasBest(m) || !middlegame(m) || captures(m, m.best) || w.length !== 1 || b.length !== 1 || isLight(w[0]) === isLight(b[0])) return false;
        return kingAttackers(afterBest(m), opp(m)).length > kingAttackers(after(m), opp(m)).length && kingAttackers(afterBest(m), opp(m)).length >= 2;
      },

      // ---- plans ----
      prophylaxis: m => {
        // The better move stops exactly what he now plays
        const s = his(m)[0];
        if (!s || !hasBest(m) || captures(m, m.best) || checks(m, m.best) || s.pos.isCapture(s.mv) || m.board.typeAt(s.mv.from) === 'k' || inDanger(m).length) return false;
        const b = afterBest(m), same = b.moves().find(x => uciOf(x) === uciOf(s.mv));
        if (!same) return true;
        const guard = bestType(m) === 'p' && b.attacks(m.best.to).indexOf(s.mv.to) >= 0;
        return guard && 'nbrq'.indexOf(s.pos.typeAt(s.mv.from)) >= 0;
      },
      space_advantage: m => hasBest(m) && middlegame(m) && moveNumber(m.board) >= 8 && bestType(m) === 'p' && !captures(m, m.best) && playedType(m) !== 'p' &&
        relRank(m.best.to, m.color) >= 3 && !isPassed(m.board, m.best.from, m.color) && !afterBest(m).attackers(opp(m), m.best.to).some(a => afterBest(m).typeAt(a) === 'p'),
      activity_over_material: m => hasBest(m) && !opening(m, 14) && captures(m, m.played) && playedType(m) !== 'p' && m.board.typeAt(m.played.to) === 'p' && !captures(m, m.best) &&
        m.best.from !== m.played.from,
      pawn_islands: m => pawnWorse(m, islands),
      initiative: m => {
        const s = his(m)[0];
        if (!s || !hasBest(m) || m.cpBefore < 50 || m.cpAfter > 50 || captures(m, m.played)) return false;
        return makesThreat(m, m.best) && !makesThreat(m, m.played);
      },
    };

    // How far the pawns have come: a simple measure for space
    function space(pos, color) { return pawnsOf(pos, color).filter(p => file(p) >= 2 && file(p) <= 5).reduce((a, p) => a + relRank(p, color) - 1, 0) * 2; }

    // ===================================================================
    // Endgame
    // ===================================================================

    const type = m => endgameType(m.board);
    const pawnEnding = m => type(m) === 'King and pawn ending';
    const rookEnding = m => type(m) === 'Rook ending';
    const only = (pos, color, types) => pos.pieceList().filter(([, p]) => p.color === color && p.type !== 'k').map(([, p]) => p.type).sort().join('') === types;
    const kingsOppose = pos => {
      const a = pos.king('w'), b = pos.king('b'), df = Math.abs(file(a) - file(b)), dr = Math.abs(rank(a) - rank(b));
      return (df === 0 && (dr === 2 || dr === 4 || dr === 6)) || (dr === 0 && (df === 2 || df === 4 || df === 6)) || (df === 2 && dr === 2);
    };
    // Key squares of a pawn: from the fifth rank the three squares in front too
    const keySquares = (pos, p, color) => {
      const r = relRank(p, color), out = [];
      if (file(p) === 0 || file(p) === 7) return [sqName(file(p) === 0 ? 1 : 6, color === 'w' ? 6 : 1), sqName(file(p) === 0 ? 1 : 6, color === 'w' ? 7 : 0)];
      for (const df of [-1, 0, 1]) { out.push(step(p, df, 2 * up(color))); if (r >= 4) out.push(step(p, df, up(color))); }
      return out.filter(Boolean);
    };
    // Can the king of the defender catch this passed pawn? toMove = the defender moves first
    const inSquare = (pos, p, color, toMove) => {
      const goal = sqName(file(p), color === 'w' ? 7 : 0);
      let left = 7 - relRank(p, color); if (relRank(p, color) === 1) left--;
      return distance(pos.king(other(color)), goal) - (toMove ? 1 : 0) <= left;
    };
    const drawnNow = m => m.cpBefore >= 150 && m.cpAfter < 70;
    const wrongBishop = (pos, color) => {
      const b = pos.pieces('b', color), p = pawnsOf(pos, color);
      if (b.length !== 1 || !p.length || pos.pieces('n', color).length + pos.pieces('r', color).length + pos.pieces('q', color).length) return false;
      const f = file(p[0]);
      return (f === 0 || f === 7) && p.every(x => file(x) === f) && isLight(b[0]) !== isLight(sqName(f, color === 'w' ? 7 : 0));
    };

    const endgame = {
      // ---- basic mates ----
      bishop_and_knight_mate: m => only(m.board, m.color, 'bn') && only(m.board, opp(m), '') && loss(m) >= 100,
      basic_mates: m => only(m.board, opp(m), '') && ['q', 'r'].some(t => only(m.board, m.color, t)),
      queen_vs_pawn_on_the_seventh: m => ['w', 'b'].some(c => only(m.board, c, 'q') && only(m.board, other(c), 'p') && relRank(pawnsOf(m.board, other(c))[0], other(c)) === 6),

      // ---- pawn endings ----
      count_tempi_in_pawn_races: m => {
        if (!pawnEnding(m)) return false;
        const promo = steps => [0, 1].map(k => steps.some((s, i) => i % 2 === k && s.mv.promotion));
        const a = promo(walkLine(after(m), m.pvAfter, 12)), b = hasBest(m) ? promo(walkLine(m.board, m.pvBest, 12)) : [false, false];
        return (a[0] && a[1]) || (b[0] && b[1]) || (a[0] && b[0]);
      },
      rule_of_the_square: m => {
        if (!pawnEnding(m) || !hasBest(m)) return false;
        const b = after(m), bb = afterBest(m);
        if (passers(b, opp(m)).some(p => relRank(p, opp(m)) >= 2 && !inSquare(b, p, opp(m), false)) &&
          !passers(bb, opp(m)).some(p => relRank(p, opp(m)) >= 2 && !inSquare(bb, p, opp(m), false))) return true;
        return bestType(m) === 'p' && isPassed(bb, m.best.to, m.color) && !inSquare(bb, m.best.to, m.color, true);
      },
      key_squares: m => {
        if (!pawnEnding(m) || !hasBest(m) || bestType(m) !== 'k' || m.cpBefore < 50) return false;
        const key = pos => pawnsOf(pos, m.color).some(p => keySquares(pos, p, m.color).indexOf(pos.king(m.color)) >= 0);
        return key(afterBest(m)) && !key(m.board) && !key(after(m));
      },
      triangulation: m => {
        if (!pawnEnding(m) || !hasBest(m) || bestType(m) !== 'k' || m.cpBefore < 100) return false;
        const [a, , b, , c] = line(m);
        if (!c || [a, b, c].some(s => s.pos.typeAt(s.mv.from) !== 'k' || s.pos.isCapture(s.mv))) return false;
        return distance(a.mv.from, c.mv.to) <= 1 && a.mv.from !== b.mv.to && new Set([a.mv.from, a.mv.to, b.mv.to]).size === 3 &&
          (c.mv.to === a.mv.from || distance(a.mv.from, b.mv.to) === 1);
      },
      shouldering: m => {
        if (!hasBest(m) || bestType(m) !== 'k' || playedType(m) !== 'k' || !(pawnEnding(m) || rookEnding(m))) return false;
        const b = afterBest(m), mine = b.king(m.color), its = b.king(opp(m));
        const p = passers(b, m.color).concat(passers(b, opp(m)));
        return distance(mine, its) === 2 && file(mine) !== file(its) && rank(mine) === rank(its) &&
          p.some(x => distance(mine, x) < distance(its, x) && Math.sign(file(x) - file(its)) === Math.sign(file(mine) - file(its)));
      },

      // ---- rook endings ----
      lucena_position: m => rookEnding(m) && hasBest(m) && m.cpBefore >= 250 && loss(m) >= 150 && pawnsOf(m.board, m.color).some(p =>
        relRank(p, m.color) === 6 && file(p) > 0 && file(p) < 7 && m.board.king(m.color) === step(p, 0, up(m.color))),
      philidor_position: m => rookEnding(m) && hasBest(m) && bestType(m) === 'r' && Math.abs(m.cpBefore) <= 80 && m.cpAfter <= -200 &&
        relRank(m.best.to, m.color) === 2 && !pawnsOf(m.board, m.color).length && pawnsOf(m.board, opp(m)).length === 1 &&
        pawnsOf(m.board, opp(m)).some(p => relRank(p, opp(m)) <= 4 &&
          Math.abs(file(m.board.king(m.color)) - file(p)) <= 1 && relRank(m.board.king(m.color), m.color) <= 1),
      cut_off_the_king: m => {
        if (!hasBest(m) || bestType(m) !== 'r' || !(rookEnding(m) || type(m) === 'Endgame' || type(m) === 'Rook and minor piece ending') || checks(m, m.best) || captures(m, m.best)) return false;
        const r = m.best.to, k = m.board.king(opp(m)), all = passers(m.board, m.color).concat(passers(m.board, opp(m)));
        const cuts = (rook, pos) => pos.typeAt(rook) === 'r' && all.some(p =>
          (Math.abs(file(k) - file(rook)) === 1 && Math.sign(file(p) - file(rook)) === -Math.sign(file(k) - file(rook)) && file(p) !== file(rook)) ||
          (Math.abs(rank(k) - rank(rook)) === 1 && Math.sign(rank(p) - rank(rook)) === -Math.sign(rank(k) - rank(rook)) && rank(p) !== rank(rook)));
        return cuts(r, afterBest(m)) && !m.board.pieces('r', m.color).some(x => cuts(x, m.board));
      },
      two_connected_passers_vs_rook: m => hasBest(m) && m.board.pieces('r', opp(m)).length === 1 && bestType(m) === 'p' &&
        connectedPassers(m.board, m.color).indexOf(m.best.from) >= 0 && relRank(m.best.from, m.color) >= 3,
      rook_on_the_seventh_in_the_endgame: m => hasBest(m) && 'nbrq'.indexOf(m.board.typeAt(m.best.to) || '-') < 0 && bestType(m) === 'r' && relRank(m.best.to, m.color) === 6 && relRank(m.best.from, m.color) !== 6 &&
        !(playedType(m) === 'r' && relRank(m.played.to, m.color) === 6) && !checks(m, m.best),

      // ---- which ending is it ----
      wrong_bishop: m => {
        const end = pos => [playLine(pos, m.pvAfter, 4), pos].some(p => wrongBishop(p, m.color));
        return m.cpBefore >= 150 && end(after(m)) && loss(m) >= 100;
      },
      opposite_colored_bishop_endings_draw: m => {
        const ocb = pos => isEndgame(pos) && endgameType(pos) === 'Opposite-colored bishop ending';
        const later = playLine(after(m), m.pvAfter, 3);
        if (drawnNow(m) && !ocb(m.board) && (ocb(after(m)) || ocb(later))) return true;       // I traded into the draw
        return hasBest(m) && m.cpAfter <= -200 && m.cpBefore > -120 && !ocb(m.board) && ocb(playLine(m.board, m.pvBest, 3)); // or missed it
      },
      same_colored_bishops_fix_pawns: m => {
        const w = m.board.pieces('b', 'w'), b = m.board.pieces('b', 'b');
        if (type(m) !== 'Bishop ending' || !hasBest(m) || w.length !== 1 || b.length !== 1) return false;
        const mine = m.color === 'w' ? w[0] : b[0];
        return bestType(m) === 'p' && !captures(m, m.best) && pawnsOf(m.board, opp(m)).some(p => m.best.to === step(p, 0, up(opp(m))) && isLight(p) === isLight(mine));
      },
      knight_endgames_are_like_pawn_endgames: m => type(m) === 'Knight ending' && hasBest(m) && ((bestType(m) === 'p' && isPassed(m.board, m.best.from, m.color)) || bestType(m) === 'k') && playedType(m) === 'n',
      queen_endings_centralize_and_check: m => type(m) === 'Queen ending' && hasBest(m) && bestType(m) === 'q' && (checks(m, m.best) || (centerDistance(m.best.to) === 0 && centerDistance(m.played.to) > 0)),
      rook_endgames_are_often_drawn: m => rookEnding(m) && drawnNow(m),

      // ---- technique ----
      trade_pieces_not_pawns_when_ahead: m => {
        if (!hasBest(m) || material(m.board, m.color) - material(m.board, opp(m)) < 2 || nonPawnMaterial(m.board, m.color) === 0) return false;
        const s = his(m)[0];
        return playedType(m) === 'p' && captures(m, m.played) && m.board.typeAt(m.played.to) === 'p' && !!s && s.mv.to === m.played.to && m.best.to !== m.played.to;
      },
      pawns_on_one_side_favor_the_defender: m => m.cpBefore >= 150 && bothWings(m.board, m.color) && his(m).length >= 2 && !bothWings(his(m)[1].pos.push(his(m)[1].mv), m.color) &&
        material(m.board, m.color) > material(m.board, opp(m)) && loss(m) >= 100 && Math.abs(swap(m).p) + Math.abs(swap(m).r) + Math.abs(swap(m).minor) + Math.abs(swap(m).q) === 0,
      activate_before_you_push: m => hasBest(m) && playedType(m) === 'p' && !captures(m, m.played) && isPassed(m.board, m.played.from, m.color) && 'kr'.indexOf(bestType(m)) >= 0 && !captures(m, m.best),
      don_t_hurry_in_won_endgames: m => hasBest(m) && m.cpBefore >= 300 && m.cpAfter < 200 && playedType(m) === 'p' && bestType(m) !== 'p',
      king_is_a_fighting_piece_in_the_endgame: m => hasBest(m) && bestType(m) === 'k' && playedType(m) !== 'k' && !m.board.inCheck() &&
        around(m.best.to).some(s => m.board.typeAt(s) === 'p' && m.board.colorAt(s) === opp(m) && !pawnGuards(m.board, opp(m), s)),
    };

    // ===================================================================
    // Where a rule stands in the list, and which general rules it replaces
    // ===================================================================

    return {
      endgame, tactical, positional,
      after: {
        queen_sacrifice_for_mate: 'missed_mate', underpromotion: 'sacrifice_on_f7_f2', pawn_fork: 'double_check', stalemate_trick: 'perpetual_check',
        opening_the_h_file: 'zwischenzug', hanging_piece_after_a_capture: 'recapture_right_piece', watch_f7_and_f2: 'trade_into_worse',
        answer_threats_with_tempo: 'pawn_to_attacked_square', two_rooks_vs_queen: 'count_the_captures', forcing_moves_first: 'checks_first',
        don_t_grab_pawns_while_undeveloped: 'king_under_fire', connect_your_rooks: 'castle_early', give_the_king_luft: 'king_under_fire',
        doubled_pawns: 'pawn_breaks', double_rooks_on_the_file: 'develop_your_pieces', prophylaxis: 'don_t_weaken_your_king_s_pawns_without_reason', initiative: 'fight_for_the_center', pawn_islands: 'improve_your_worst_piece',
        bishop_and_knight_mate: 'avoid_stalemate', count_tempi_in_pawn_races: 'avoid_stalemate', trade_pieces_not_pawns_when_ahead: 'activate_the_king',
      },
      replaces: {
        knight_fork: ['missed_fork'], pawn_fork: ['missed_fork'], queen_fork: ['missed_fork'], relative_pin: ['absolute_pin'],
        discovered_check: ['discovered_attack'], windmill: ['discovered_check', 'discovered_attack'],
        overloaded_piece: ['remove_the_defender'], deflection: ['remove_the_defender', 'missed_winning_move'], decoy: ['missed_winning_move'],
        respond_to_center_pawns_in_front_of_your_pieces: ['ignored_threat', 'check_his_last_move_for_a_threat', 'loose_piece'],
        check_his_last_move_for_a_threat: ['ignored_threat', 'loose_piece'],
        keep_pieces_protected: [], re_check_after_his_move: ['missed_free_material'], hanging_piece_after_a_capture: ['loose_piece'],
        bring_another_piece_before_checking: ['pointless_check'], queen_needs_company: ['pointless_check'],
        avoid_self_pins: ['pin_allowed'], avoid_pieces_on_the_same_line_as_your_king: ['pin_allowed', 'skewer_allowed'],
        calculate_to_a_quiet_position: ['count_the_captures'], rook_vs_minor_piece: ['count_the_captures', 'loose_piece'],
        overextended_pawns: ['pawn_to_attacked_square'], watch_the_long_diagonals: [],
        develop_toward_the_center: ['knight_on_the_rim', 'don_t_move_a_piece_twice'],
        half_open_files_for_rooks: ['rooks_belong_on_open_files'], double_rooks_on_the_file: ['rooks_belong_on_open_files'],
        rook_on_the_open_file_before_minor_pieces_arrive: ['rooks_belong_on_open_files'], activate_the_rooks_early: ['rooks_belong_on_open_files'],
        weak_squares: ['knights_need_outposts'], knight_on_the_sixth: ['weak_squares', 'knights_need_outposts'],
        pawn_chains_attack_the_base: ['pawn_breaks'], minority_attack: ['pawn_breaks', 'space_advantage'], open_the_position_when_ahead_in_development: ['pawn_breaks'],
        advance_on_the_side_the_pawns_point: ['space_advantage'], central_pawn_duo: ['fight_for_the_center', 'space_advantage'],
        protected_passed_pawn: ['create_a_passed_pawn'], outside_passed_pawn: ['pawn_majority', 'passed_pawns_must_be_pushed'],
        two_connected_passers_vs_rook: ['connected_passed_pawns', 'passed_pawns_must_be_pushed'], connected_passed_pawns: ['passed_pawns_must_be_pushed'],
        key_squares: ['opposition', 'activate_the_king'], shouldering: ['opposition', 'activate_the_king'], triangulation: ['opposition'],
        king_is_a_fighting_piece_in_the_endgame: ['activate_the_king'], don_t_hurry_in_won_endgames: ['stay_alert_when_winning'],
        rook_endgames_are_often_drawn: ['stay_alert_when_winning'], initiative: ['improve_your_worst_piece'],
        checks_captures_threats: ['missed_winning_move'],
      },
    };
  });

  // =====================================================================
  // Practical rules: these need the game around the move, not the position
  // =====================================================================

  /*
   * g: left   seconds on my clock after the move      (null when the game has no clock times)
   *    spent  seconds used for this move
   *    base   seconds at the start of the game
   *    after_mistake  my previous move was a mistake too
   *    book   the position was still in an opening of the book, but the move wasn't
   */
  function practical(m, g) {
    const out = [], known = g.left !== null && g.spent !== null, quick = known && g.spent <= Math.max(2, g.base / 200);
    if (known && g.left <= Math.min(30, g.base / 10)) out.push('handle_time_trouble');
    else if (quick && m.cpBefore >= 300) out.push('don_t_play_fast_when_winning');
    else if (quick && m.rules.indexOf('zwischenzug') >= 0) out.push('don_t_play_on_autopilot');
    else if (quick && g.left >= g.base / 3 && m.winLoss >= 12) out.push('use_your_clock_wisely');
    if (g.after_mistake) out.push('recover_after_a_mistake');
    if (g.book) out.push('trust_your_preparation');
    return out;
  }

  // Clock times from the PGN text, as chess.com and lichess write them: {[%clk 0:09:58.3]}
  function clocks(pgn, timeControl) {
    const list = [...pgn.matchAll(/\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/g)].map(x => +x[1] * 3600 + +x[2] * 60 + +x[3]);
    const tc = /^(\d+)(?:\+(\d+))?$/.exec(timeControl || '');
    return tc && list.length ? { list: list, base: +tc[1], inc: +(tc[2] || 0) } : null;
  }
  // What the clock says about move number ply (0 = White's first move)
  function clockAt(c, ply) {
    if (!c || c.list[ply] === undefined) return { left: null, spent: null, base: 0 };
    const before = ply >= 2 ? c.list[ply - 2] : c.base;
    return { left: c.list[ply], spent: Math.max(0, before + c.inc - c.list[ply]), base: c.base };
  }

  Object.assign(root.Coach, {
    practical, clocks, clockAt,
    PRACTICAL_IDS: ['handle_time_trouble', 'don_t_play_fast_when_winning', 'don_t_play_on_autopilot', 'use_your_clock_wisely',
      'recover_after_a_mistake', 'trust_your_preparation'],
  });
})(typeof window !== 'undefined' ? window : globalThis);
