/*
 * maia.js - human-like opponent: Maia networks (Lc0 format, trained on human
 * lichess games at one rating each) running directly in JavaScript.
 *
 * Maia does not search. It predicts which move a human of that rating would
 * play, so it makes human mistakes too.
 *
 *   const net = Maia.loadNet(protobufBytes);        // bytes of maia-1500.pb (already un-gzipped)
 *   const moves = Maia.predict(net, positions);     // positions: list of FEN, oldest first
 *   // => [{uci, p}, ...] sorted by probability
 *
 * Needs chess.js (global Chess) and the two tables MAIA_POLICY (1858 move strings)
 * and MAIA_CONV_MAP (4672 entries), set by the page before use.
 */
(function (root) {
  'use strict';
  const ChessLib = (typeof Chess !== 'undefined') ? Chess
    : (typeof require !== 'undefined' ? require('./chess.js').Chess : null);

  // ---------------------------------------------------------------- protobuf

  function readVarint(buf, pos) {
    let result = 0, shift = 0, b;
    do { b = buf[pos.i++]; result += (b & 0x7f) * Math.pow(2, shift); shift += 7; } while (b & 0x80);
    return result;
  }

  // Message as {fieldNumber: [values]}; length-delimited values stay Uint8Array
  function message(buf) {
    const out = {}, pos = { i: 0 };
    while (pos.i < buf.length) {
      const key = readVarint(buf, pos), num = Math.floor(key / 8), wt = key & 7;
      let v;
      if (wt === 0) v = readVarint(buf, pos);
      else if (wt === 1) { v = buf.subarray(pos.i, pos.i + 8); pos.i += 8; }
      else if (wt === 2) { const len = readVarint(buf, pos); v = buf.subarray(pos.i, pos.i + len); pos.i += len; }
      else if (wt === 5) { v = buf.subarray(pos.i, pos.i + 4); pos.i += 4; }
      else throw new Error('Unsupported protobuf wire type ' + wt);
      (out[num] = out[num] || []).push(v);
    }
    return out;
  }

  function f32(bytes) { return new DataView(bytes.buffer, bytes.byteOffset, 4).getFloat32(0, true); }

  // Weights are stored as 16-bit values between min_val and max_val
  function layer(buf) {
    if (!buf) return null;
    const m = message(buf);
    if (!m[3]) return null;
    const lo = m[1] ? f32(m[1][0]) : 0, hi = m[2] ? f32(m[2][0]) : 0;
    const raw = m[3][0], n = raw.length / 2, out = new Float32Array(n);
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.length);
    for (let i = 0; i < n; i++) out[i] = lo + (hi - lo) * dv.getUint16(2 * i, true) / 65535;
    return out;
  }

  // Convolution with batch norm folded in: y = w' * x + b'
  function convBlock(buf) {
    const m = message(buf);
    const g = k => (m[k] ? layer(m[k][0]) : null);
    const w = g(1), bias = g(2), mean = g(3), variance = g(4), gamma = g(5), beta = g(6);
    const outCh = mean ? mean.length : bias.length;
    const per = w.length / outCh;
    const W = new Float32Array(w.length), B = new Float32Array(outCh);
    for (let o = 0; o < outCh; o++) {
      let scale = variance ? 1 / Math.sqrt(variance[o] + 1e-5) : 1;
      if (gamma && gamma.length) scale *= gamma[o];
      let shift = (bias && bias.length ? bias[o] : 0) - (mean ? mean[o] : 0);
      shift = shift * scale + (beta && beta.length ? beta[o] : 0);
      for (let i = 0; i < per; i++) W[o * per + i] = w[o * per + i] * scale;
      B[o] = shift;
    }
    return { w: W, b: B, out: outCh, inCh: per / 9 };
  }

  function loadNet(bytes) {
    const net = message(bytes);
    const W = message(net[10][0]);
    const res = W[2].map(r => {
      const rm = message(r);
      let se = null;
      if (rm[3]) {
        const s = message(rm[3][0]);
        se = { w1: layer(s[1][0]), b1: layer(s[2][0]), w2: layer(s[3][0]), b2: layer(s[4][0]) };
      }
      return { c1: convBlock(rm[1][0]), c2: convBlock(rm[2][0]), se: se };
    });
    if (!W[11]) throw new Error('Only nets with a convolutional policy head are supported');
    return { input: convBlock(W[1][0]), res: res, pol1: convBlock(W[11][0]), pol: convBlock(W[3][0]) };
  }

  // ---------------------------------------------------------------- forward pass

  // 3x3 convolution on 8x8 planes, 'same' padding. x: Float32Array(C*64)
  function conv3(x, cb, relu) {
    const C = cb.inCh, O = cb.out, out = new Float32Array(O * 64), w = cb.w;
    for (let o = 0; o < O; o++) {
      const ob = o * 64, wo = o * C * 9;
      for (let s = 0; s < 64; s++) out[ob + s] = cb.b[o];
      for (let c = 0; c < C; c++) {
        const xb = c * 64, wc = wo + c * 9;
        for (let ky = 0; ky < 3; ky++) {
          for (let kx = 0; kx < 3; kx++) {
            const wt = w[wc + ky * 3 + kx];
            if (wt === 0) continue;
            const dy = ky - 1, dx = kx - 1;
            const y0 = Math.max(0, -dy), y1 = Math.min(8, 8 - dy), x0 = Math.max(0, -dx), x1 = Math.min(8, 8 - dx);
            for (let y = y0; y < y1; y++) {
              const orow = ob + y * 8, irow = xb + (y + dy) * 8 + dx;
              for (let xx = x0; xx < x1; xx++) out[orow + xx] += wt * x[irow + xx];
            }
          }
        }
      }
    }
    if (relu) for (let i = 0; i < out.length; i++) if (out[i] < 0) out[i] = 0;
    return out;
  }

  function forward(net, planes) {
    let x = conv3(planes, net.input, true);
    for (const r of net.res) {
      let y = conv3(x, r.c1, true);
      y = conv3(y, r.c2, false);
      if (r.se) {
        const C = r.c2.out, seCh = r.se.b1.length;
        const avg = new Float32Array(C);
        for (let c = 0; c < C; c++) { let s = 0; for (let i = 0; i < 64; i++) s += y[c * 64 + i]; avg[c] = s / 64; }
        const h = new Float32Array(seCh);
        for (let j = 0; j < seCh; j++) {
          let s = r.se.b1[j];
          for (let c = 0; c < C; c++) s += r.se.w1[j * C + c] * avg[c];
          h[j] = s > 0 ? s : 0;
        }
        for (let c = 0; c < C; c++) {
          let g = r.se.b2[c], b = r.se.b2[C + c];
          for (let j = 0; j < seCh; j++) { g += r.se.w2[c * seCh + j] * h[j]; b += r.se.w2[(C + c) * seCh + j] * h[j]; }
          const gate = 1 / (1 + Math.exp(-g));
          for (let i = 0; i < 64; i++) y[c * 64 + i] = y[c * 64 + i] * gate + b;
        }
      }
      for (let i = 0; i < y.length; i++) { const v = y[i] + x[i]; y[i] = v > 0 ? v : 0; }
      x = y;
    }
    const p1 = conv3(x, net.pol1, true);
    const p = conv3(p1, net.pol, false);     // 80 planes, the first 73 are used
    const logits = new Float32Array(1858).fill(-1e9);
    const map = root.MAIA_CONV_MAP;
    for (let k = 0; k < map.length; k++) if (map[k] >= 0) logits[map[k]] = p[k];
    return logits;
  }

  // ---------------------------------------------------------------- input planes

  const ORDER = ['p', 'n', 'b', 'r', 'q', 'k'];

  // positions: list of FEN strings, oldest first; the last one is the position to play
  function encode(positions) {
    const planes = new Float32Array(112 * 64);
    const cur = new ChessLib(positions[positions.length - 1]);
    const us = cur.turn(), them = us === 'w' ? 'b' : 'w';
    const fenKey = f => f.split(' ').slice(0, 4).join(' ');
    const keys = positions.map(fenKey);
    const hist = positions.slice().reverse().slice(0, 8);
    hist.forEach((fen, i) => {
      const g = new ChessLib(fen);
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = g.get(String.fromCharCode(97 + f) + (r + 1));
          if (!p) continue;
          const t = ORDER.indexOf(p.type) + (p.color === us ? 0 : 6);
          const rr = us === 'b' ? 7 - r : r;
          planes[(i * 13 + t) * 64 + rr * 8 + f] = 1;
        }
      }
      // repetition plane: this position occurred before
      const idx = positions.length - 1 - i, k = keys[idx];
      if (keys.slice(0, idx).indexOf(k) >= 0) planes.fill(1, (i * 13 + 12) * 64, (i * 13 + 13) * 64);
    });
    const parts = positions[positions.length - 1].split(' ');
    const castling = parts[2], aux = 104;
    const has = c => castling.indexOf(c) >= 0;
    const fill = (pl, v) => planes.fill(v, pl * 64, pl * 64 + 64);
    if (us === 'w' ? has('Q') : has('q')) fill(aux + 0, 1);
    if (us === 'w' ? has('K') : has('k')) fill(aux + 1, 1);
    if (them === 'w' ? has('Q') : has('q')) fill(aux + 2, 1);
    if (them === 'w' ? has('K') : has('k')) fill(aux + 3, 1);
    if (us === 'b') fill(aux + 4, 1);
    fill(aux + 5, parseInt(parts[4], 10) || 0);
    fill(aux + 7, 1);
    return planes;
  }

  let policyIndex = null;
  function moveIndex(mv, us) {
    if (!policyIndex) { policyIndex = {}; root.MAIA_POLICY.forEach((m, i) => { policyIndex[m] = i; }); }
    let from = mv.from, to = mv.to;
    if (mv.flags.indexOf('k') >= 0) to = 'h' + from[1];        // castling = king takes own rook
    if (mv.flags.indexOf('q') >= 0) to = 'a' + from[1];
    const flip = s => s[0] + (9 - parseInt(s[1], 10));
    if (us === 'b') { from = flip(from); to = flip(to); }
    let s = from + to;
    if (mv.promotion && mv.promotion !== 'n') s += mv.promotion;  // knight promotion is the plain move
    return policyIndex[s];
  }

  function predict(net, positions) {
    const logits = forward(net, encode(positions));
    const g = new ChessLib(positions[positions.length - 1]);
    const us = g.turn();
    const moves = g.moves({ verbose: true });
    const lg = moves.map(m => logits[moveIndex(m, us)]);
    const max = Math.max(...lg);
    const e = lg.map(v => Math.exp(v - max)), sum = e.reduce((a, b) => a + b, 0);
    return moves.map((m, i) => ({ uci: m.from + m.to + (m.promotion || ''), san: m.san, p: e[i] / sum }))
      .sort((a, b) => b.p - a.p);
  }

  // Pick a move like a human would: mostly the favourite, sometimes another likely one
  function choose(predictions, randomness) {
    const r = randomness === undefined ? 1 : randomness;
    const pool = predictions.filter(m => m.p >= 0.05);
    if (!pool.length || r <= 0) return predictions[0];
    const w = pool.map(m => Math.pow(m.p, 1 / r)), total = w.reduce((a, b) => a + b, 0);
    let x = Math.random() * total;
    for (let i = 0; i < pool.length; i++) { x -= w[i]; if (x <= 0) return pool[i]; }
    return pool[0];
  }

  root.Maia = { loadNet, predict, choose, encode, forward };
})(typeof window !== 'undefined' ? window : globalThis);
