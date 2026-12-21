// Runs the detector test positions through coach.js with Stockfish.js 10 in node
require('./src/coach.js');
const { Pos, buildMoment, Engine } = globalThis.Coach;
const STOCKFISH = require('./src/stockfish.js');
const sf = STOCKFISH();
const handlers = [];
sf.onmessage = line => handlers.forEach(h => h(typeof line === 'string' ? line : line.data));
const engine = new Engine({ post: c => sf.postMessage(c), onLine: h => handlers.push(h) });

const CASES = [
  ["back_rank", "r6k/1q4pp/3Q4/8/3p4/4p1KP/8/5R2 b - - 1 38", "e2"],
  ["missed_fork", "r3k3/8/8/1N6/8/8/8/4K3 w - - 0 1", "Ke2"],
  ["skewer", "8/8/8/3k3r/8/8/8/R5K1 w - - 0 1", "Kg2"],
  ["missed_mate", "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", "Kf1"],
  ["smothered_mate", "6rk/6pp/8/6N1/8/8/8/6K1 w - - 0 1", "Kf2"],
  ["ignored_threat", "4k3/8/8/2p5/3Q4/8/8/4K3 w - - 0 1", "Ke2"],
  ["opposition", "8/8/4k3/8/4K3/4P3/8/8 w - - 0 1", "Kd3"],
  ["passed_pawns_must_be_pushed", "8/8/1P2k3/8/8/8/8/7K w - - 0 1", "Kg2"],
  ["greek_gift_sacrifice", "rnbq1rk1/pppn1ppp/4p3/3pP3/1b1P4/2NB1N2/PPP2PPP/R1BQK2R w KQ - 0 7", "a3"],
  ["mate_threat_allowed", "3r4/5ppp/4bbk1/1Q6/3BP3/2PK1q2/PP2R3/8 w - - 0 43", "Re3"],
  ["loose_piece", "7r/5ppp/1Q2b1k1/4p3/4P2b/2P2Bq1/PP3R2/R1B1K3 w Q - 1 32", "Be3"],
  ["keep_a_defender_near_the_king", "rnbq1rk1/pp1pbppp/4pn2/2p3B1/3P4/2NBPN2/PPP2PPP/R2QK2R b KQ - 2 6", "Nd5"],
  ["mate_threat_allowed", "rnb2r2/pp1pqppk/8/3p2N1/2pP3P/4P3/PPP2PP1/R2QK2R b KQ - 1 11", "Kg8"],
  ["ignored_threat", "r2q1rk1/p5pp/2p5/1p2n3/3P1B2/2PQ2P1/PP5P/R4K1R w - - 0 22", "Kg2"],
  ["queen_pawn_grab", "2kr1b1r/ppp2ppp/7n/3Pp3/2B1P1b1/2P3Pq/PP3Q1P/RNB1K2R w KQ - 0 12", "Qxa7"],
  ["avoid_stalemate", "7k/8/5K2/8/8/8/8/6Q1 w - - 0 1", "Qg6"],
];

(async () => {
  let ok = 0;
  const t0 = Date.now();
  for (const [id, fen, san] of CASES) {
    const pos = new Pos(fen);
    const mv = pos.moves().find(m => m.san.replace(/[+#]/g, '') === san);
    const before = await engine.analyse(fen, 14);
    const after = pos.push(mv);
    const info = after.isOver() ? null : await engine.analyse(after.fen, 14);
    const m = buildMoment(pos, mv, before, info);
    const pass = m.rules.includes(id);
    ok += pass;
    console.log((pass ? 'OK   ' : 'FAIL ') + id.padEnd(30) + ' best=' + (m.best ? m.best.san : '-').padEnd(7) + JSON.stringify(m.rules));
  }
  console.log(ok + ' / ' + CASES.length + ' passed in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
  process.exit(0);
})();
