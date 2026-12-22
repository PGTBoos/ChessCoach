/*
 * app.js - the page: trainer (play against Stockfish with the coach),
 * game report, and the rules / openings browser.
 *
 * Data and the engine come either from inline <script> tags (single-file build)
 * or from files next to the page (rules.json, openings.json, pieces.json, stockfish.js).
 */
{
const $ = id => document.getElementById(id);
const C = window.Coach;
const t = I18N.t;                       // text in the chosen language
const M = I18N.san;                     // move with local piece letters
const VERSION = '1.4';      // the same as versionName in android/AndroidManifest.xml
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Opponent levels. Stockfish.js 10 has no Elo setting: skill level plus think time.
const LEVELS = [
  { no: 1, skill: 0, ms: 100 },
  { no: 2, skill: 2, ms: 150 },
  { no: 3, skill: 4, ms: 200 },
  { no: 4, skill: 6, ms: 300 },
  { no: 5, skill: 9, ms: 400 },
  { no: 6, skill: 12, ms: 600 },
  { no: 7, skill: 16, ms: 800 },
  { no: 8, skill: 20, ms: 1000 },
  // Human-like: Maia networks trained on lichess games at one rating (lichess ratings)
  { maia: 1100 },
  { maia: 1300 },
  { maia: 1500 },
  { maia: 1700 },
  { maia: 1900 },
];
function levelName(l) {
  if (l.maia) return t('Human-like {n} (Maia)', { n: l.maia });
  return l.no === 8 ? t('Level 8 - full strength') : t('Level {n}', { n: l.no });
}
const COLORS = { played: '#d64545', best: '#2e9e4f', reply: '#e89a2b', hint: '#4a78a8' };

let RULES = {}, RULE_LIST = [], OPENINGS = [], PIECES = {};
let player = null, analyst = null;

// ---------------------------------------------------------------- loading

async function loadJSON(id, url) {
  const el = $(id);
  if (el) return JSON.parse(el.textContent);
  const r = await fetch(url);
  return r.json();
}

let workerUrl = null;
function makeEngine() {
  let w;
  const src = $('sf-src');
  if (src) {
    // Single-file build: the engine source sits in the page
    if (!workerUrl) workerUrl = URL.createObjectURL(new Blob([src.textContent], { type: 'application/javascript' }));
    w = new Worker(workerUrl);
  } else if (window.SF_URL) {
    // Hosted page: a small worker that pulls the engine from a CDN, with a second CDN as fallback
    const urls = [window.SF_URL, window.SF_URL2].filter(Boolean);
    const code = 'var urls = ' + JSON.stringify(urls) + ', done = false;\n' +
      'for (var i = 0; i < urls.length && !done; i++) { try { importScripts(urls[i]); done = true; } catch (e) { if (i === urls.length - 1) throw e; } }';
    if (!workerUrl) workerUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
    w = new Worker(workerUrl);
  } else {
    w = new Worker('stockfish.js');
  }
  const handlers = [];
  w.onmessage = e => handlers.forEach(h => h(e.data));
  w.onerror = e => engineFailed(t('The engine could not be loaded') + (e && e.message ? ' (' + e.message + ')' : ''));
  const engine = new C.Engine({ post: c => w.postMessage(c), onLine: h => handlers.push(h) });
  engine.ready.then(() => { engine.ok = true; });
  setTimeout(() => { if (!engine.ok) engineFailed(t('The engine did not start within 30 seconds')); }, 30000);
  return engine;
}

// Shown under the board and in the coach panel, so a silent opponent never goes unexplained
function engineFailed(why) {
  if (T.engineError) return;
  T.engineError = why;
  T.thinking = false;
  render();
}

const store = {
  get(key, fallback) { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage not available */ } },
};

// ---------------------------------------------------------------- Maia networks

// Small IndexedDB store for Maia files the user loaded (they stay in this browser)
const idb = {
  open() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open('chesscoach', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  },
  async get(key) {
    try {
      const db = await this.open();
      return await new Promise(res => { const q = db.transaction('files').objectStore('files').get(key); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); });
    } catch (e) { return null; }
  },
  async set(key, value) {
    try {
      const db = await this.open();
      await new Promise(res => { const t = db.transaction('files', 'readwrite'); t.objectStore('files').put(value, key); t.oncomplete = res; t.onerror = res; });
    } catch (e) { /* not available */ }
  },
};

async function gunzip(bytes) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;     // already unpacked
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const maiaNets = {};
// The net for a rating: from the page itself (single-file build), or loaded earlier by the user
async function maiaNet(rating) {
  if (maiaNets[rating]) return maiaNets[rating];
  let gz = null;
  const inline = $('maia-' + rating);
  if (inline) gz = Uint8Array.from(atob(inline.textContent.trim()), c => c.charCodeAt(0));
  else gz = await idb.get('maia-' + rating);
  if (!gz) return null;
  maiaNets[rating] = Maia.loadNet(await gunzip(gz));
  return maiaNets[rating];
}

async function loadMaiaFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const m = /(1[1-9]00)/.exec(file.name);
  const rating = m ? +m[1] : LEVELS[T.level].maia;
  try {
    maiaNets[rating] = Maia.loadNet(await gunzip(bytes));
  } catch (e) {
    setStatus(t('That file is not a Maia network: {error}', { error: e.message }));
    render();
    return;
  }
  await idb.set('maia-' + rating, bytes);
  setStatus(t('Maia {n} loaded. It stays available in this browser.', { n: rating }));
  render();
  maybeEngineMove();
}

// ---------------------------------------------------------------- board drawing

function pieceSVG(p) { return p ? PIECES[p.color + p.type.toUpperCase()] || '' : ''; }

// A red cross over the king that is checkmated
const MATE_CROSS = '<svg class="mate" viewBox="0 0 10 10"><path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5" stroke="#d11919" stroke-width="1.5" stroke-linecap="round"/></svg>';

// opts: {flipped, sel, targets:[{sq, capture}], last:{from,to}, check, mate, mine:Set, his:Set, missed, coords}
function boardHTML(pos, opts) {
  let html = '';
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const f = opts.flipped ? 7 - col : col, r = opts.flipped ? row : 7 - row;
      const sq = C.sqName(f, r);
      const cls = ['sq'];
      if ((f + r) % 2 === 1) cls.push('l');
      if (opts.last && (sq === opts.last.from || sq === opts.last.to)) cls.push('last');
      if (sq === opts.sel) cls.push('sel');
      if (sq === opts.check) cls.push('chk');
      if (sq === opts.missed) cls.push('missed');
      const piece = pos.get(sq);
      let inner = (opts.mine && opts.mine.has(sq) ? '<i class="mine"></i>' : '') + pieceSVG(piece) +
        (opts.his && opts.his.has(sq) ? '<i class="his' + (piece ? ' corner' : '') + '"></i>' : '') + (sq === opts.mate ? MATE_CROSS : '');
      const target = opts.targets && opts.targets.find(x => x.sq === sq);
      if (target) inner += target.capture ? '<div class="ring"></div>' : '<div class="dot"></div>';
      if (opts.coords) {
        if (row === 7) inner += '<span class="co cf">' + 'abcdefgh'[f] + '</span>';
        if (col === 0) inner += '<span class="co cr">' + (r + 1) + '</span>';
      }
      html += '<div class="' + cls.join(' ') + '" data-sq="' + sq + '">' + inner + '</div>';
    }
  }
  return html;
}

function arrowSVG(from, to, color, flipped) {
  const pt = sq => {
    const f = C.file(sq), r = C.rank(sq);
    return flipped ? [7 - f + 0.5, r + 0.5] : [f + 0.5, 7 - r + 0.5];
  };
  const [x1, y1] = pt(from), [x2, y2] = pt(to);
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
  if (!len) return '';
  const ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
  const tipX = x2 - ux * 0.12, tipY = y2 - uy * 0.12;
  const bx = tipX - ux * 0.38, by = tipY - uy * 0.38;
  return '<g opacity="0.82"><line x1="' + x1 + '" y1="' + y1 + '" x2="' + bx + '" y2="' + by +
    '" stroke="' + color + '" stroke-width="0.17" stroke-linecap="round"/><polygon points="' +
    [tipX, tipY, bx + nx * 0.24, by + ny * 0.24, bx - nx * 0.24, by - ny * 0.24].join(',') + '" fill="' + color + '"/></g>';
}

// ================================================================ TRAINER

class Node {
  constructor(parent, mv, fen) { this.parent = parent; this.mv = mv; this.fen = fen; this.children = []; }
  pos() { return new C.Pos(this.fen, this.mv); }
}

const T = {
  root: null, node: null, player: 'w', opp: true, flipped: false, sel: null, promo: null,
  feedback: null, hint: null, threat: null, his: null, engineError: '', token: 0, thinking: false, level: 3, status: '',
  mode: 'game',          // 'game', 'puzzle', 'drill' or 'endgame'
  pz: null, dr: null, eg: null, clock: null,
};

function bump() { T.token++; T.thinking = false; }
// For debugging from the browser console
window.chessCoach = { T: T, render: () => render() };

function newGame(color, fen) {
  T.root = new Node(null, null, fen || START);
  T.node = T.root;
  T.player = color;
  T.opp = true;
  T.flipped = color === 'b';
  T.feedback = null; T.hint = null; T.sel = null;
  T.mode = 'game'; T.pz = T.dr = T.eg = null;
  bump();
  if (player) player.newGame();
  setStatus(t('New game. You play {color}.', { color: I18N.side(color) }));
  startClock();
  render();
  maybeEngineMove();
}

function goto(node) {
  T.node = node; T.sel = null; T.hint = null;
  bump();
  render();
}

function pathTo(node) {
  const path = [];
  for (let n = node; n.parent; n = n.parent) path.push(n);
  return path.reverse();
}

function playMove(mv, byUser) {
  if (byUser && T.mode === 'puzzle') { puzzleMove(mv); return; }
  if (byUser && T.mode === 'drill') { drillMove(mv); return; }
  const pos = T.node.pos();
  if (clockLive()) clockMoved(pos.turn());
  const uci = C.uciOf(mv);
  let child = T.node.children.find(c => C.uciOf(c.mv) === uci);
  if (!child) {
    const next = pos.push(mv);
    child = new Node(T.node, next.last, next.fen);
    T.node.children.push(child);
  }
  const beforeNode = T.node;
  T.node = child; T.sel = null; T.hint = null;
  if (byUser) {
    bump();
    judge(beforeNode, child, T.token);
    setStatus(t('Coach is looking at {move} ...', { move: M(child.mv.san) }));
    T.judging = true;
  }
  const after = child.pos();
  if (after.isOver()) setStatus(t('Game over: {result}', { result: resultText(after) }));
  if (T.mode === 'endgame') endgameCheck();
  render();
  if (byUser) maybeEngineMove();
}

function resultText(pos) {
  if (pos.isCheckmate()) return pos.turn() === 'w' ? t('Black wins by checkmate') : t('White wins by checkmate');
  if (pos.isStalemate()) return t('draw by stalemate');
  return t('draw');
}

function maybeEngineMove() {
  const pos = T.node.pos();
  if (!T.opp || pos.isOver() || pos.turn() === T.player || !player) return;
  if (T.mode === 'puzzle' || T.mode === 'drill' || (T.clock && T.clock.flag)) return;
  if (T.mode === 'endgame' && T.eg && T.eg.state !== 'play') return;
  // Endgame drills are always against full strength
  const tok = T.token, lv = T.mode === 'endgame' ? LEVELS[7] : LEVELS[T.level], before = T.node;
  const done = uci => {
    if (tok !== T.token) return;
    T.thinking = false;
    const mv = T.node.pos().find(uci);
    if (mv) { playMove(mv, false); analyseHisMove(before, T.node); } else render();
  };
  if (lv.maia) {
    maiaNet(lv.maia).then(net => {
      if (!net) {                                    // the panel asks for the Maia file
        setStatus(t('This human-like opponent needs its network file first (see the panel), or choose a Stockfish level.'));
        render();
        return;
      }
      T.thinking = true;
      render();
      // A short pause feels more natural, and lets the page draw first
      setTimeout(() => {
        const fens = pathTo(T.node).map(n => n.fen);
        fens.unshift(T.root.fen);
        const choice = Maia.choose(Maia.predict(net, fens), 1);
        done(choice.uci);
      }, 350);
    });
    return;
  }
  T.thinking = true;
  render();
  player.play(pos.fen, lv.ms, lv.skill).then(r => done(r.best));
  setTimeout(() => {
    if (tok === T.token && T.thinking && T.node === before) {
      T.thinking = false;
      setStatus(player.ok ? t('The opponent did not answer. Switch the opponent off and on to ask again.') : t('The engine has not started yet.'));
      render();
    }
  }, 30000);
}

/*
 * After his move:
 *  - judge it like your own moves; if it was weak, invite you to punish it
 *  - his idea: what would he play if he could move again? Shown when that
 *    move gains clearly more than the current evaluation.
 */
async function analyseHisMove(beforeNode, node) {
  const depth = +$('cdepth').value;
  const pos = node.pos();
  const before = await analyst.analyse(beforeNode.fen, depth);
  const now = pos.isOver() ? null : await analyst.analyse(pos.fen, depth);
  const m = C.buildMoment(beforeNode.pos(), node.mv, before, now);
  beforeNode.ev = whitePov(m.cpBefore, m.mateBefore, m.color);
  node.ev = whitePov(m.cpAfter, m.mateAfter, m.color);
  if (T.node === node) renderGraph();
  const v = C.verdict(m);
  if (v === 'inaccuracy' || v === 'mistake') {
    const punish = now ? pos.find(now.pv[0]) : null;
    T.his = { node: node, verdict: v, punish: punish, revealed: false,
      gain: () => C.describe(-m.cpAfter, m.mateAfter === null ? null : -m.mateAfter) };
    if (T.node === node) render();
  }
  if (!now || pos.inCheck()) return;
  const nb = pos.nullMove();
  if (!nb) return;
  const nul = await analyst.analyse(nb.fen, Math.min(depth, 12));
  const scoreOf = i => i.mate !== null ? (i.mate > 0 ? 10000 - i.mate : -10000 - i.mate) : i.cp;
  const hisNow = -scoreOf(now), hisIfFree = scoreOf(nul);
  const mv = nb.find(nul.pv[0]);
  if (!mv || hisIfFree - hisNow < 150) return;
  T.threat = { node: node, text: () => C.sentence(mv.san, C.describeMove(nb, mv, T.player)) };
  if (T.node === node) render();
}

async function judge(beforeNode, afterNode, tok) {
  const depth = +$('cdepth').value;
  const pos = beforeNode.pos(), mv = afterNode.mv;
  const before = await analyst.analyse(pos.fen, depth);
  const ap = afterNode.pos();
  const after = ap.isOver() ? null : await analyst.analyse(ap.fen, depth);
  if (tok !== T.token && T.node !== afterNode && !isDescendant(T.node, afterNode)) return;
  const m = C.buildMoment(pos, mv, before, after);
  m.beforeNode = beforeNode;
  m.afterNode = afterNode;
  // A move that follows a known opening line is a book move, not judged by the engine
  const sans = pathTo(afterNode).map(n => n.mv.san.replace(/[+#]/g, ''));
  const book = T.root.fen === START && OPENINGS.find(o => sans.length <= o.moves.length &&
    sans.every((s, i) => s === o.moves[i].replace(/[+#]/g, '')));
  if (book) m.book = book.name;
  beforeNode.ev = whitePov(m.cpBefore, m.mateBefore, m.color);
  afterNode.ev = whitePov(m.cpAfter, m.mateAfter, m.color);
  // Your mistakes in the trainer feed the puzzles and the progress overview
  const v = C.verdict(m);
  if (!book && (T.mode === 'game' || T.mode === 'endgame') && (v === 'mistake' || (v === 'inaccuracy' && m.rules.length))) {
    addPuzzle(m, 'trainer');
    recordRules(m.rules, 'trainer');
  }
  T.feedback = m;
  if (T.judging) setStatus('');
  render();
}

function isDescendant(node, ancestor) {
  for (let n = node; n; n = n.parent) if (n === ancestor) return true;
  return false;
}

// ---------------------------------------------------------------- trainer input

function onBoardClick(e) {
  const el = e.target.closest('.sq');
  if (el && S.on) { setupClick(el.dataset.sq); return; }
  if (!el || T.promo) return;
  if (T.clock && T.clock.flag) return;
  if (T.mode === 'puzzle' && T.pz && T.pz.state !== 'solve') return;
  if (T.mode === 'drill' && T.dr && T.dr.state !== 'play') return;
  const sq = el.dataset.sq, pos = T.node.pos();
  if (pos.isOver()) return;
  const usersTurn = !T.opp || pos.turn() === T.player;
  if (!usersTurn || T.thinking) return;
  const piece = pos.get(sq);
  if (T.sel === null || (piece && piece.color === pos.turn())) {
    T.sel = piece && piece.color === pos.turn() ? sq : null;
    render();
    return;
  }
  const options = pos.moves().filter(m => m.from === T.sel && m.to === sq);
  if (!options.length) { T.sel = null; render(); return; }
  if (options.length > 1) {            // promotion: let the player choose
    T.promo = options;
    renderPromo();
    return;
  }
  playMove(options[0], true);
}

function renderPromo() {
  const box = $('promo');
  if (!T.promo) { box.hidden = true; box.innerHTML = ''; return; }
  const color = T.node.pos().turn();
  box.innerHTML = ['q', 'r', 'b', 'n'].map(p =>
    '<button data-p="' + p + '" aria-label="' + esc(I18N.form('a', p)) + '">' + pieceSVG({ color: color, type: p }) + '</button>').join('');
  box.hidden = false;
}

function takeBack() {
  let n = T.node;
  if (n.parent) n = n.parent;
  while (n.parent && T.opp && n.pos().turn() !== T.player) n = n.parent;
  T.feedback = null;
  goto(n);
  setStatus(t('Took back. Play another move: it becomes a new variation.'));
}

async function hint() {
  const tok = T.token, node = T.node;
  setStatus(t('Looking for a hint ...'));
  const r = await analyst.analyse(node.fen, +$('cdepth').value);
  if (tok !== T.token) return;
  const mv = node.pos().find(r.pv[0]);
  if (mv) { T.hint = { node: node, mv: mv }; setStatus(t('Hint: the blue arrow. Try to see why it is good.')); render(); }
}

function playFromHere() {
  T.player = T.node.pos().turn();
  T.flipped = T.player === 'b';
  T.opp = true;
  bump();
  setStatus(t('You continue from here with {color}.', { color: I18N.side(T.player) }));
  T.mode = 'game';
  startClock();
  render();
  maybeEngineMove();
}

function setStatus(s) { T.status = s; T.judging = false; }

// ---------------------------------------------------------------- saved points

function points() { return store.get('chesscoach.points', []); }

function savePoint() {
  const path = pathTo(T.node);
  const pos = T.node.pos();
  const last = T.node.mv ? C.moveNumber(T.node.parent.pos()) + (T.node.parent.pos().turn() === 'w' ? '.' : '...') + M(T.node.mv.san) : t('start');
  const op = C.findOpening(path.map(n => n.mv.san), OPENINGS);
  const list = points();
  const name = (list.length + 1) + '. ' + last + (op ? ' (' + op.title + ')' : '');
  list.push({ name: name, start: T.root.fen, moves: path.map(n => C.uciOf(n.mv)), player: T.player });
  store.set('chesscoach.points', list);
  setStatus(t('Saved point: {name}', { name: name }));
  render();
}

function openPoint(i) {
  const p = points()[i];
  if (!p) return;
  loadLine(p.start, p.moves, p.player, p.moves.length);
  setStatus(t('Loaded {name}. Play on, or step back and try something else.', { name: p.name }));
  render();
  maybeEngineMove();
}

function deletePoint(i) {
  const list = points();
  const [gone] = list.splice(i, 1);
  store.set('chesscoach.points', list);
  setStatus(t('Deleted {name}', { name: gone ? gone.name : '' }));
  render();
}

// Build a tree from a start position and UCI moves, stop at ply 'at'
function loadLine(startFen, ucis, playerColor, at) {
  T.root = new Node(null, null, startFen || START);
  let n = T.root, target = T.root;
  ucis.forEach((u, i) => {
    const mv = n.pos().find(u);
    if (!mv) return;
    const next = n.pos().push(mv);
    const child = new Node(n, next.last, next.fen);
    n.children.push(child);
    n = child;
    if (i < at) target = child;
  });
  T.node = target;
  T.player = playerColor || 'w';
  T.flipped = T.player === 'b';
  T.opp = true;
  T.feedback = null; T.hint = null; T.sel = null;
  T.mode = 'game';
  stopClock();
  bump();
}

// ---------------------------------------------------------------- PGN

/*
 * All games in a text. The piece letters may be from another language
 * (Pf3, Sf3, Cf3): I18N.readPgn finds the reading with only legal moves.
 * The list also has .skipped (unreadable games) and .pgnLang (language found).
 */
function parsePGNs(text) {
  const games = [];
  games.skipped = 0;
  games.pgnLang = '';
  text.replace(/\r/g, '').replace(/^\uFEFF/, '').split(/\n\s*\n(?=\s*\[)/).map(chunk => chunk.trim()).filter(Boolean).forEach(chunk => {
    let g = null;
    const found = I18N.readPgn(chunk, pgn => {
      g = new Chess();
      return g.load_pgn(pgn, { sloppy: true });
    });
    if (found === null) { games.skipped++; return; }
    if (found) games.pgnLang = found;
    const headers = g.header();
    const moves = g.history({ verbose: true });
    games.push({ headers: headers, start: headers.FEN || START, ucis: moves.map(C.uciOf), sans: moves.map(m => m.san), clocks: C.clocks(chunk, headers.TimeControl) });
  });
  return games;
}

function exportPGN() {
  const moveText = (parent, child, force) => {
    const p = parent.pos(), num = C.moveNumber(p);
    return p.turn() === 'w' ? num + '. ' + child.mv.san : (force ? num + '... ' + child.mv.san : child.mv.san);
  };
  const walk = (node, force) => {
    const out = [];
    if (!node.children.length) return out;
    const main = node.children[0];
    out.push(moveText(node, main, force));
    for (const v of node.children.slice(1)) out.push('(' + [moveText(node, v, true)].concat(walk(v, false)).join(' ') + ')');
    return out.concat(walk(main, node.children.length > 1));
  };
  const head = ['[Event "Chess coach trainer"]', '[Site "Chess coach"]',
    '[White "' + (T.player === 'w' ? 'Me' : 'Stockfish') + '"]', '[Black "' + (T.player === 'b' ? 'Me' : 'Stockfish') + '"]'];
  head.push('[Result "*"]');
  if (T.root.fen !== START) head.push('[SetUp "1"]', '[FEN "' + T.root.fen + '"]');
  return head.join('\n') + '\n\n' + walk(T.root, false).join(' ') + ' *\n';
}

// ---------------------------------------------------------------- trainer rendering

// All squares the pieces of this color attack or guard
function attackedSquares(pos, color) {
  const out = new Set();
  pos.pieceList().forEach(([sq, p]) => { if (p.color === color) pos.attacks(sq).forEach(s => out.add(s)); });
  return out;
}

// After a weak move of mine: where the better move would have gone, until I move again
function missedSquare() {
  const fb = T.feedback;
  if (!fb || !fb.best || fb.sameAsBest || fb.book || T.mode === 'puzzle' || T.mode === 'drill') return null;
  if (T.node !== fb.afterNode && T.node.parent !== fb.afterNode) return null;
  return ['inaccuracy', 'mistake'].indexOf(C.verdict(fb)) >= 0 ? fb.best.to : null;
}

function render() {
  if (S.on) { renderSetup(); renderPoints(); return; }
  const pos = T.node.pos();
  const targets = T.sel ? pos.moves().filter(m => m.from === T.sel).map(m => ({ sq: m.to, capture: pos.isCapture(m) })) : [];
  const check = pos.inCheck() ? pos.king(pos.turn()) : null;
  $('board').innerHTML = boardHTML(pos, { flipped: T.flipped, sel: T.sel, targets: targets, last: T.node.mv, check: check,
    mate: pos.isCheckmate() ? check : null, mine: T.fields === 1 || T.fields === 2 ? attackedSquares(pos, T.player) : null,
    his: T.fields >= 2 ? attackedSquares(pos, T.player === 'w' ? 'b' : 'w') : null, missed: missedSquare(), coords: true });

  // Arrows: the coach's view of the position before your move, or a hint
  let arrows = '';
  const fb = T.feedback;
  if (fb && fb.beforeNode === T.node && fb.best && !fb.sameAsBest) {
    arrows += arrowSVG(fb.played.from, fb.played.to, COLORS.played, T.flipped);
    arrows += arrowSVG(fb.best.from, fb.best.to, COLORS.best, T.flipped);
  }
  if (T.hint && T.hint.node === T.node) arrows += arrowSVG(T.hint.mv.from, T.hint.mv.to, COLORS.hint, T.flipped);
  if (T.his && T.his.node === T.node && T.his.revealed && T.his.punish)
    arrows += arrowSVG(T.his.punish.from, T.his.punish.to, COLORS.best, T.flipped);
  $('arrows').innerHTML = arrows;
  renderPromo();

  $('b-opp').classList.toggle('on', T.opp);
  $('b-opp').textContent = T.opp ? t('Opponent on') : t('Opponent off');
  const es = $('engine-state');
  es.classList.toggle('bad', !!T.engineError);
  es.textContent = T.engineError ? T.engineError + '. ' + t('Reload the page, or use the downloaded Chess coach.html.')
    : T.thinking ? t('Opponent is thinking...') : (T.status || '');

  renderCoach();
  if (T.mode === 'endgame' && T.eg) {
    $('coach').insertAdjacentHTML('afterbegin', endgameBanner());
    $('eg-retry').onclick = () => startEndgame(T.eg.i);
    $('eg-stop').onclick = () => endMode(t('Endgame drill stopped.'));
  }
  renderMoves();
  renderGraph();
  renderClocks();
  renderPoints();
  renderMaiaBox();
}

function renderMaiaBox() {
  const box = $('maia-box'), lv = LEVELS[T.level];
  if (!lv.maia) { box.hidden = true; return; }
  box.hidden = false;
  if (maiaNets[lv.maia]) { box.innerHTML = esc(t('Maia {n} plays like a lichess player of that rating, mistakes included (chess.com is roughly 200 lower).', { n: lv.maia })); return; }
  if (box.dataset.asked === String(lv.maia)) return;
  box.dataset.asked = String(lv.maia);
  maiaNet(lv.maia).then(net => {
    if (net) { box.dataset.asked = ''; render(); maybeEngineMove(); return; }
    box.innerHTML = esc(t('This opponent needs the Maia {n} network (1.3 MB). Download maia-{n}.pb.gz from the page below (folder maia_weights) and pick it here:', { n: lv.maia })) +
      ' <a href="https://github.com/CSSLab/maia-chess/tree/master/maia_weights">github.com/CSSLab/maia-chess</a> <input type="file" id="maia-file" accept=".gz,.pb">';
    $('maia-file').onchange = e => { if (e.target.files[0]) loadMaiaFile(e.target.files[0]); };
  });
}

// What the position says right now, for the side to move (his last move, threats)
function situationHTML() {
  const pos = T.node.pos();
  if (pos.isOver() || (T.opp && pos.turn() !== T.player) || T.thinking) return '';
  const lines = [];
  if (T.node.mv && T.node.parent && T.opp) {
    const d = C.describeMove(T.node.parent.pos(), T.node.mv, T.player);
    lines.push('<b>' + t('His move') + '</b> ' + esc(C.sentence(T.node.mv.san, d)));
  }
  if (T.his && T.his.node === T.node) {
    const h = T.his;
    lines.push('<span class="good"><b>' + (h.verdict === 'mistake' ? t('His mistake!') : t('His inaccuracy!')) + '</b> ' +
      esc(t('That was not his best move. For you it is now: {score}. Can you find how to punish it?', { score: h.gain() })) + '</span>' +
      (h.punish ? (h.revealed ? ' <span>' + t('Punish it with') + ' <b>' + esc(M(h.punish.san)) + '</b> (' + t('green arrow') + '): ' +
        esc(C.describeMove(pos, h.punish, T.player).join(', ') || t('the strongest move')) + '.</span>'
        : ' <button id="reveal" style="min-height:32px;padding:2px 10px">' + t('Show me') + '</button>') : ''));
  }
  C.warnings(pos).forEach(w => lines.push('<span class="warn">' + esc(w) + '</span>'));
  if (T.threat && T.threat.node === T.node) lines.push('<span class="warn">' + t('His threat:') + ' ' + esc(T.threat.text()) + '</span>');
  return lines.length ? '<div class="now">' + lines.map(l => '<div>' + l + '</div>').join('') + '</div>' : '';
}

function rulesHTML(ids, n) {
  return ids.slice(0, n).map(id => RULES[id] ?
    '<div class="rule"><b>' + esc(RULES[id].title) + '</b><span class="small">' + esc(RULES[id].advice) + '</span></div>' : '').join('');
}

function renderCoach() {
  const fb = T.feedback, box = $('coach');
  if (T.mode === 'puzzle' && T.pz) { renderPuzzleCoach(box); return; }
  if (T.mode === 'drill' && T.dr) { renderDrillCoach(box); return; }
  if (T.engineError) {
    box.innerHTML = '<h3 class="bad">' + t('The engine is not running') + '</h3><div class="small">' + esc(T.engineError) + '. ' +
      t('The opponent and the coach both need it. Reload the page; if it keeps happening, open the downloaded Chess coach.html, which has the engine built in.') + '</div>';
    return;
  }
  const status = T.status && !T.judging ? '<div class="small" style="margin-top:6px">' + esc(T.status) + '</div>' : '';
  if (!fb) {
    box.innerHTML = '<h3>' + t('Your move') + '</h3><div class="small">' +
      esc(T.status || t('Click a piece, then a square. The coach comments on every move you make.')) + '</div>' + situationHTML();
    return;
  }
  if (fb.book) {
    box.innerHTML = '<h3 class="good">' + esc(M(fb.label)) + ' - ' + t('book move') + '</h3><div class="small">' +
      esc(t('Part of: {opening}. See the ideas under Rules.', { opening: openingTitle(fb.book) })) + '</div>' + situationHTML() + status;
    return;
  }
  const v = C.verdict(fb);
  const head = { best: t('best move'), good: t('good'), inaccuracy: t('inaccuracy'), mistake: t('mistake') }[v], cls = { best: 'good', good: 'good', inaccuracy: 'warn', mistake: 'bad' }[v];
  const ex = C.explain(fb, T.player);
  let html = '<h3 class="' + cls + '">' + esc(M(fb.label)) + ' - ' + head + '</h3>';
  html += '<div class="small">' + esc(C.describe(fb.cpBefore, fb.mateBefore)) + ' &rarr; ' + esc(C.describe(fb.cpAfter, fb.mateAfter)) +
    (fb.phase ? ' - ' + esc(t(fb.phase)) : '') + '</div>';
  html += '<div class="exp"><div><b>' + t('You') + '</b> ' + esc(ex.played) + '</div>';
  if ((v === 'inaccuracy' || v === 'mistake') && fb.best) {
    if (ex.reply) html += '<div><b>' + t('His answer') + '</b> ' + esc(ex.reply) + '</div>';
    html += '<div><b>' + t('Better') + '</b> ' + esc(ex.best) + ' <button id="show-me" style="min-height:32px;padding:2px 10px">' + t('Show me') + '</button></div></div>';
    html += fb.rules.length ? rulesHTML(fb.rules, 3)
      : '<div class="small">' + t('No known pattern: compare your move (red) with the better move (green).') + '</div>';
    const ap = fb.board.push(fb.played);
    if (fb.pvAfter.length > 1) html += '<div class="small">' + t('His best line:') + ' ' + esc(C.lineSan(ap, fb.pvAfter, 8)) + '</div>';
    html += '<div class="small">' + t('Better line:') + ' ' + esc(C.lineSan(fb.board, fb.pvBest, 8)) + '</div>';
  } else {
    if (!fb.sameAsBest && fb.best) html += '<div class="small">' + esc(t('The engine prefers {move}. Yours is fine too.', { move: ex.best })) + '</div>';
    html += '</div>';
  }
  html += situationHTML() + status;
  box.innerHTML = html;
  const sm = $('show-me');
  if (sm) sm.onclick = () => { const f = T.feedback; T.node = f.beforeNode; T.sel = null; bump(); T.feedback = f; render(); };
}

function renderMoves() {
  const path = pathTo(T.node);
  // Show the full current line: path plus its main continuation
  const line = path.slice();
  for (let n = T.node; n.children.length; n = n.children[0]) line.push(n.children[0]);
  const op = C.findOpening(line.map(n => n.mv.san), OPENINGS);
  $('opening-name').textContent = op ? t('Opening:') + ' ' + op.title + ' (' + op.eco + ')' : '';
  $('moves').innerHTML = line.length ? line.map((n, i) => {
    const p = n.parent.pos();
    const num = p.turn() === 'w' ? C.moveNumber(p) + '.' : (i === 0 ? C.moveNumber(p) + '...' : '');
    return '<span data-i="' + i + '" class="' + (n === T.node ? 'cur' : '') + '">' + esc(num + M(n.mv.san)) + '</span>';
  }).join('') : '<span class="small">' + t('No moves yet.') + '</span>';
  $('moves').onclick = e => { const s = e.target.closest('span[data-i]'); if (s) goto(line[+s.dataset.i]); };

  // Nearest branch point in the current line
  const branch = path.slice().reverse().find(n => n.parent.children.length > 1);
  if (!branch) { $('vars').innerHTML = ''; return; }
  const p = branch.parent.pos();
  const where = C.moveNumber(p) + (p.turn() === 'w' ? '.' : '...');
  $('vars').innerHTML = '<div class="small">' + esc(t('Variations at move {n}', { n: where })) + '</div><div class="chips">' +
    branch.parent.children.map((c, i) => '<button data-v="' + i + '" class="' + (c === branch ? 'on' : '') + '">' + esc(M(c.mv.san)) + '</button>').join('') + '</div>';
  $('vars').onclick = e => { const b = e.target.closest('button[data-v]'); if (b) goto(branch.parent.children[+b.dataset.v]); };
}

function renderPoints() {
  const list = points();
  $('points').innerHTML = list.length ? list.map((p, i) =>
    '<div class="row"><button data-open="' + i + '">' + esc(p.name) + '</button><button data-del="' + i + '">' + t('Delete') + '</button></div>').join('')
    : '<span class="small">' + t('None yet. Press Save point to keep the current position and its moves.') + '</span>';
}

// ================================================================ REPORT

// Two famous old games, to try the report without games of your own
const SAMPLE = `[Event "Paris Opera"]
[Date "1858"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0

[Event "Immortal Game, London"]
[Date "1851"]
[White "Adolf Anderssen"]
[Black "Lionel Kieseritzky"]
[Result "1-0"]

1. e4 e5 2. f4 exf4 3. Bc4 Qh4+ 4. Kf1 b5 5. Bxb5 Nf6 6. Nf3 Qh6 7. d3 Nh5 8. Nh4 Qg5 9. Nf5 c6 10. g4 Nf6 11. Rg1 cxb5 12. h4 Qg6 13. h5 Qg5 14. Qf3 Ng8 15. Bxf4 Qf6 16. Nc3 Bc5 17. Nd5 Qxb2 18. Bd6 Bxg1 19. e5 Qxa1+ 20. Ke2 Na6 21. Nxg7+ Kd8 22. Qf6+ Nxf6 23. Be7# 1-0`;

let reportRunning = false;
const REPORT_GAMES = [];

async function runReport() {
  if (reportRunning) return;
  const games = parsePGNs($('rep-pgn').value);
  if (!games.length) { $('rep-status').textContent = t('No games found. Paste PGN text or open a .pgn file.'); return; }
  const playerName = $('rep-player').value.trim().toLowerCase();
  store.set('chesscoach.player', $('rep-player').value.trim());
  const depth = +$('rep-depth').value;
  reportRunning = true;
  $('rep-go').disabled = true;
  $('rep-train').hidden = true;
  const since = Date.now();
  let added = 0;
  REPORT_GAMES.length = 0;
  $('rep-out').innerHTML = '';
  const total = games.reduce((a, g) => a + g.ucis.length + 1, 0);
  let done = 0;
  const t0 = Date.now();

  for (const g of games) {
    const white = (g.headers.White || '?'), black = (g.headers.Black || '?');
    const pc = white.toLowerCase() === playerName ? 'w' : black.toLowerCase() === playerName ? 'b' : null;
    const opening = C.findOpening(g.sans, OPENINGS);
    const book = opening ? opening.moves.length : 0;

    // Engine pass: one analysis per position
    const positions = [new C.Pos(g.start)];
    const moves = [];
    for (const u of g.ucis) {
      const p = positions[positions.length - 1], mv = p.find(u);
      if (!mv) break;
      moves.push(mv);
      positions.push(p.push(mv));
    }
    const infos = [];
    await analyst.newGame();
    for (const p of positions) {
      infos.push(p.isOver() ? null : await analyst.analyse(p.fen, depth));
      done++;
      $('rep-bar').style.width = (100 * done / total).toFixed(1) + '%';
      const secs = (Date.now() - t0) / 1000, left = secs / done * (total - done);
      $('rep-status').textContent = t('Analysing {white} - {black}: position {n} of {total} (about {s} s left)',
        { white: white, black: black, n: done, total: total, s: Math.ceil(left) });
    }

    // Judge my moves
    const moments = [];
    let lastMistake = -9;      // ply of my last mistake
    moves.forEach((mv, i) => {
      const pos = positions[i];
      if (i < book || (pc && pos.turn() !== pc) || !infos[i]) return;
      if (infos[i].pv[0] === C.uciOf(mv)) return;   // engine's own move: never a mistake
      const loss = C.moveLoss(pos, mv, infos[i], infos[i + 1]);
      if (loss < 6) return;
      const m = C.buildMoment(pos, mv, infos[i], infos[i + 1]);
      const v = C.verdict(m);
      if (v === 'good') return;
      m.kind = v === 'mistake' ? 'Mistake' : 'Inaccuracy';
      m.ply = i;
      // Rules about the clock and the game, behind the first rule about the position
      const san = s => s.replace(/[+#]/g, ''), played = g.sans.slice(0, i).map(san);
      m.rules.splice(1, 0, ...C.practical(m, Object.assign(C.clockAt(g.clocks, i), {
        after_mistake: m.kind === 'Mistake' && lastMistake === i - 2,
        book: g.start === START && i >= 4 && OPENINGS.some(o => o.moves.length > i && played.every((s, k) => s === san(o.moves[k]))),
      })));
      if (m.kind === 'Mistake') lastMistake = i;
      if (m.kind === 'Mistake' || m.rules.length) moments.push(m);
    });
    // Mistakes become puzzles and count in the progress overview (only your own moves)
    moments.forEach(m => { if (pc) { if (addPuzzle(m, 'report')) added++; recordRules(m.rules, 'game'); } });
    const evals = positions.map((p, i) => infos[i] ? whitePov(infos[i].cp, infos[i].mate, p.turn())
      : (p.isCheckmate() ? (p.turn() === 'w' ? -1000 : 1000) : 0));
    REPORT_GAMES.push({ g: g, white: white, black: black, pc: pc, opening: opening, moments: moments, evals: evals });
    renderReport();
  }
  $('rep-status').textContent = [t('Done. Games: {n}, new puzzles from your mistakes: {puzzles}.', { n: games.length, puzzles: added }),
    games.pgnLang ? t('The moves were written in another language ({name}); I converted them.', { name: games.pgnLang }) : '',
    games.skipped ? t('Games I could not read: {n}.', { n: games.skipped }) : '',
    REPORT_GAMES.every(r => !r.pc) ? t('Your username is not in these games, so the moves of both sides were judged and no puzzles were made.') : ''].filter(Boolean).join(' ');
  if (added) {
    $('rep-train').hidden = false;
    $('rep-train').textContent = t('Train these mistakes now ({n})', { n: added });
    $('rep-train').onclick = () => startPuzzles(true, since);
  }
  reportRunning = false;
  $('rep-go').disabled = false;
}

function renderReport() {
  const counts = {};
  REPORT_GAMES.forEach(r => r.moments.forEach(m => m.rules.slice(0, 2).forEach(id => { counts[id] = (counts[id] || 0) + 1; })));
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5);
  let html = top.length ? '<div class="card"><b>' + t('Rules to train') + '</b><ol class="train">' +
    top.map(([id, n]) => '<li>' + esc(RULES[id] ? RULES[id].title : id) + ' (' + n + 'x)</li>').join('') + '</ol></div>' : '';

  REPORT_GAMES.forEach((r, gi) => {
    html += '<div class="game"><h2>' + esc(r.white) + ' - ' + esc(r.black) + ' <span class="small">' + esc(r.g.headers.Result || '') + '</span></h2>';
    if (r.evals) html += graphSVG(r.evals, r.moments.map(m => m.ply + 1)) +
      '<div class="small">' + t('Evaluation per move (above the line is good for White); red dots are your critical moments.') + '</div>';
    if (r.opening) {
      const op = r.opening;
      const sides = [];
      if (r.pc !== 'b') sides.push([t('Ideas for White'), op.white]);
      if (r.pc !== 'w') sides.push([t('Ideas for Black'), op.black]);
      html += '<div class="op"><b>' + t('Opening:') + ' ' + esc(op.title) + '</b> <span class="small">(' + esc(op.eco) + ', ' + esc(M(op.moves.join(' '))) + ')</span>' +
        sides.filter(s => s[1].length).map(([title, ideas]) => '<div class="small"><b>' + title + '</b></div><ul>' + ideas.map(i => '<li>' + esc(i) + '</li>').join('') + '</ul>').join('') +
        (op.traps.length ? '<div class="small"><b>' + t('Traps and typical mistakes') + '</b></div><ul>' + op.traps.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '') + '</div>';
    }
    if (!r.moments.length) html += '<p class="small">' + t('No critical moments in this game.') + '</p>';
    r.moments.forEach((m, mi) => {
      const flipped = m.color === 'b';
      let arrows = arrowSVG(m.played.from, m.played.to, COLORS.played, flipped);
      if (m.best) arrows += arrowSVG(m.best.from, m.best.to, COLORS.best, flipped);
      if (m.pvAfter.length) arrows += arrowSVG(m.pvAfter[0].slice(0, 2), m.pvAfter[0].slice(2, 4), COLORS.reply, flipped);
      const ap = m.board.push(m.played);
      html += '<div class="mom"><div class="mini"><div class="board">' + boardHTML(m.board, { flipped: flipped, last: m.board.last }) +
        '</div><svg class="arrows" viewBox="0 0 8 8">' + arrows + '</svg></div><div>' +
        '<h3 style="margin:0">' + esc(M(m.label)) + ' <span class="small">' + (m.kind === 'Mistake' ? t('mistake') : t('inaccuracy')) + (m.phase ? ' - ' + esc(t(m.phase)) : '') + '</span></h3>' +
        '<div class="small">' + t('Before:') + ' ' + esc(C.describe(m.cpBefore, m.mateBefore)) + '<br>' + t('After:') + ' ' + esc(C.describe(m.cpAfter, m.mateAfter)) + '</div>' +
        (() => {
          const ex = C.explain(m, r.pc || m.color);
          return '<div class="exp"><div><b>' + t('You') + '</b> ' + esc(ex.played) + '</div>' +
            (ex.reply ? '<div><b>' + t('His answer') + '</b> ' + esc(ex.reply) + '</div>' : '') +
            (ex.best ? '<div><b>' + t('Better') + '</b> ' + esc(ex.best) + '</div>' : '') + '</div>';
        })() +
        (m.rules.length ? rulesHTML(m.rules, 3)
          : '<div class="rule"><b>' + t('No rule matched') + '</b><span class="small">' + t('A deeper idea; study the engine lines.') + '</span></div>') +
        (m.pvAfter.length ? '<div class="small">' + t('His punishment:') + ' ' + esc(C.lineSan(ap, m.pvAfter, 6)) + '</div>' : '') +
        '<div class="small">' + t('Better line:') + ' ' + esc(C.lineSan(m.board, m.pvBest, 6)) + '</div>' +
        '<button style="margin-top:8px" data-train="' + gi + ':' + mi + '">' + t('Practise this position') + '</button>' +
        '</div></div>';
    });
    html += '</div>';
  });
  $('rep-out').innerHTML = html;
}

function practise(gi, mi) {
  const r = REPORT_GAMES[gi], m = r.moments[mi];
  loadLine(r.g.start, r.g.ucis, m.color, m.ply);
  T.opp = true;
  setStatus(t('Practise: find a better move than {move}. The game continues as a variation.', { move: M(m.played.san) }));
  showTab('play');
  render();
}

// ================================================================ RULES

function renderRules() {
  const q = $('rules-q').value.trim().toLowerCase();
  const hit = s => !q || s.toLowerCase().indexOf(q) >= 0;
  const cats = [];
  RULE_LIST.forEach(r => { if (cats.indexOf(r.category) < 0) cats.push(r.category); });
  let shown = 0, html = '';
  cats.forEach(c => {
    const list = RULE_LIST.filter(r => r.category === c && hit(r.title + ' ' + r.advice + ' ' + t(c)));
    if (!list.length) return;
    shown += list.length;
    html += '<div class="rcat"><h2>' + esc(t(c)) + '</h2><div class="rlist">' + list.map(r =>
      '<div class="card"><b>' + esc(r.title) + (r.detector ? '<span class="tag">auto</span>' : '') + '</b><span class="small">' + esc(r.advice) + '</span></div>').join('') + '</div></div>';
  });
  const fams = [];
  OPENINGS.forEach(o => { if (fams.indexOf(o.family) < 0) fams.push(o.family); });
  let ops = 0;
  fams.forEach(f => {
    const list = OPENINGS.filter(o => o.family === f && hit([o.name, o.title, o.eco, M(o.moves.join(' '))].concat(o.white, o.black, o.traps).join(' ')));
    if (!list.length) return;
    ops += list.length;
    html += '<div class="rcat"><h2>' + t('Openings:') + ' ' + esc(t(f)) + '</h2><div class="rlist">' + list.map(o =>
      '<div class="card"><b>' + esc(o.title) + ' <span class="small">' + esc(o.eco) + '</span></b><code class="small">' + esc(M(o.moves.join(' '))) + '</code>' +
      [[t('White'), o.white], [t('Black'), o.black], [t('Traps'), o.traps]].filter(x => x[1].length).map(([title, l]) =>
        '<div class="small" style="margin-top:6px"><b>' + title + '</b></div><ul style="margin:2px 0 0 18px;padding:0">' + l.map(i => '<li class="small">' + esc(i) + '</li>').join('') + '</ul>').join('') +
      '<div class="row" style="margin-top:8px"><button data-op="' + OPENINGS.indexOf(o) + '">' + t('Play this line') + '</button>' +
      '<button data-star="' + OPENINGS.indexOf(o) + '" class="' + (repertoire().indexOf(o.name) >= 0 ? 'on' : '') + '">' +
      (repertoire().indexOf(o.name) >= 0 ? t('In my repertoire') : t('Add to repertoire')) + '</button></div></div>').join('') + '</div></div>';
  });
  $('rules-out').innerHTML = html || '<p class="small">' + t('Nothing found.') + '</p>';
  $('rules-count').textContent = t('{n} rules, {m} openings', { n: shown, m: ops });
}

function playOpening(i) {
  const o = OPENINGS[i];
  const g = new Chess(), ucis = [];
  for (const s of o.moves) { const mv = g.move(s, { sloppy: true }); if (!mv) break; ucis.push(C.uciOf(mv)); }
  const color = ucis.length % 2 === 0 ? 'w' : 'b';
  loadLine(START, ucis, color, ucis.length);
  setStatus(o.title + '. ' + t('You continue from here with {color}.', { color: I18N.side(color) }));
  showTab('play');
  render();
  maybeEngineMove();
}

// ================================================================ SETUP

const S = { on: false, pieces: {}, tool: 'wP', flipped: false };
const PALETTE = ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'del', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP'];

function fenToSetup(fen) {
  const parts = fen.trim().split(/\s+/);
  const pieces = {};
  parts[0].split('/').forEach((row, ri) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) f += +ch;
      else { pieces[C.sqName(f, 7 - ri)] = { type: ch.toLowerCase(), color: ch === ch.toUpperCase() ? 'w' : 'b' }; f++; }
    }
  });
  S.pieces = pieces;
  $('su-turn').value = parts[1] === 'b' ? 'b' : 'w';
  const c = parts[2] || '-';
  ['K', 'Q', 'k', 'q'].forEach(k => { $('su-' + k).checked = c.indexOf(k) >= 0; });
  $('su-ep').value = parts[3] && parts[3] !== '-' ? parts[3] : '';
  $('su-num').value = parts[5] || '1';
}

// Castling is only possible with king and rook on their original squares
function castlingAllowed(k) {
  const at = (sq, color, type) => S.pieces[sq] && S.pieces[sq].color === color && S.pieces[sq].type === type;
  return { K: at('e1', 'w', 'k') && at('h1', 'w', 'r'), Q: at('e1', 'w', 'k') && at('a1', 'w', 'r'),
           k: at('e8', 'b', 'k') && at('h8', 'b', 'r'), q: at('e8', 'b', 'k') && at('a8', 'b', 'r') }[k];
}

function setupFen() {
  const rows = [];
  for (let r = 7; r >= 0; r--) {
    let row = '', empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = S.pieces[C.sqName(f, r)];
      if (!p) { empty++; continue; }
      if (empty) { row += empty; empty = 0; }
      row += p.color === 'w' ? p.type.toUpperCase() : p.type;
    }
    rows.push(row + (empty ? empty : ''));
  }
  const castle = ['K', 'Q', 'k', 'q'].filter(k => $('su-' + k).checked && castlingAllowed(k)).join('') || '-';
  const ep = /^[a-h][36]$/.test($('su-ep').value.trim()) ? $('su-ep').value.trim() : '-';
  const num = Math.max(1, parseInt($('su-num').value, 10) || 1);
  return rows.join('/') + ' ' + $('su-turn').value + ' ' + castle + ' ' + ep + ' 0 ' + num;
}

function validateSetup(fen) {
  const list = Object.entries(S.pieces);
  const kings = c => list.filter(([, p]) => p.type === 'k' && p.color === c).length;
  if (kings('w') !== 1 || kings('b') !== 1) return t('Each side needs exactly one king.');
  if (list.some(([sq, p]) => p.type === 'p' && (sq[1] === '1' || sq[1] === '8'))) return t('Pawns cannot stand on the first or last rank.');
  const v = new Chess().validate_fen(fen);
  if (!v.valid) return v.error;
  const parts = fen.split(' ');
  parts[1] = parts[1] === 'w' ? 'b' : 'w';
  parts[3] = '-';
  const other = new Chess(parts.join(' '));
  if (other.in_check()) return t('The side that is not to move is in check: that cannot happen in a real game.');
  return '';
}

function startSetup() {
  S.on = true;
  S.flipped = T.flipped;
  fenToSetup(T.node.fen);
  $('su-player').value = T.opp ? T.player : 'both';
  $('setup').hidden = false;
  $('coach').hidden = true;
  bump();
  render();
}

function endSetup() {
  S.on = false;
  $('setup').hidden = true;
  $('coach').hidden = false;
}

function setupClick(sq) {
  const cur = S.pieces[sq];
  if (S.tool === 'del') delete S.pieces[sq];
  else {
    const color = S.tool[0], type = S.tool[1].toLowerCase();
    if (cur && cur.color === color && cur.type === type) delete S.pieces[sq];
    else {
      if (type === 'k') Object.keys(S.pieces).forEach(s => { if (S.pieces[s].type === 'k' && S.pieces[s].color === color) delete S.pieces[s]; });
      S.pieces[sq] = { type: type, color: color };
    }
  }
  render();
}

function renderSetup() {
  const view = { get: sq => S.pieces[sq] || null };
  $('board').innerHTML = boardHTML(view, { flipped: S.flipped, coords: true });
  $('arrows').innerHTML = '';
  $('palette').innerHTML = PALETTE.map(p => '<button data-tool="' + p + '" class="' + (S.tool === p ? 'on' : '') + '" aria-label="' +
    (p === 'del' ? t('Erase') : (p[0] === 'w' ? t('White') : t('Black')) + ': ' + I18N.form('the', p[1].toLowerCase())) + '">' +
    (p === 'del' ? '<span style="font-size:13px">' + t('Erase') + '</span>' : pieceSVG({ color: p[0], type: p[1].toLowerCase() })) + '</button>').join('');
  ['K', 'Q', 'k', 'q'].forEach(k => {
    const ok = castlingAllowed(k), box = $('su-' + k);
    box.disabled = !ok;
    if (!ok) box.checked = false;
  });
  const fen = setupFen();
  if (document.activeElement !== $('su-fen')) $('su-fen').value = fen;
  $('su-err').textContent = validateSetup(fen);
  $('engine-state').textContent = t('Setting up a position');
}

function finishSetup() {
  const fen = setupFen(), err = validateSetup(fen);
  if (err) { $('su-err').textContent = err; return; }
  const who = $('su-player').value;
  endSetup();
  const turn = fen.split(' ')[1];
  loadLine(fen, [], who === 'both' ? turn : who, 0);
  T.opp = who !== 'both';
  T.flipped = who === 'b';
  setStatus(t('Position set up.') + ' ' + (turn === 'w' ? t('White to move') : t('Black to move')) + '.');
  startClock();
  render();
  maybeEngineMove();
}

function wireSetup() {
  $('b-setup').onclick = startSetup;
  $('palette').addEventListener('click', e => { const b = e.target.closest('[data-tool]'); if (b) { S.tool = b.dataset.tool; render(); } });
  ['su-turn', 'su-ep', 'su-num', 'su-K', 'su-Q', 'su-k', 'su-q'].forEach(id => $(id).addEventListener('change', render));
  $('su-start').onclick = () => { fenToSetup(START); render(); };
  $('su-clear').onclick = () => { S.pieces = {}; ['K', 'Q', 'k', 'q'].forEach(k => { $('su-' + k).checked = false; }); render(); };
  $('su-flip').onclick = () => { S.flipped = !S.flipped; render(); };
  $('su-loadfen').onclick = () => {
    const f = $('su-fen').value.trim();
    if (!/^[rnbqkpRNBQKP1-8\/]+(\s+[wb])?/.test(f)) { $('su-err').textContent = t('That does not look like a FEN.'); return; }
    fenToSetup(f + (f.split(/\s+/).length < 2 ? ' w - - 0 1' : ''));
    $('su-fen').blur();
    render();
  };
  $('su-copyfen').onclick = () => {
    const f = setupFen();
    $('su-fen').value = f; $('su-fen').select();
    try { navigator.clipboard.writeText(f).then(() => { $('su-err').textContent = ''; }, () => {}); } catch (e) { /* select and copy by hand */ }
  };
  $('su-done').onclick = finishSetup;
  $('su-cancel').onclick = () => { endSetup(); render(); };
}

function downloadText(name, text, msgEl) {
  if (window.ChessApp) {                 // Android app: let the user choose where to save
    window.ChessApp.saveFile(name, text);
    msgEl.textContent = t('Choose where to save {name}.', { name: name });
    return;
  }
  try {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/x-chess-pgn' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    msgEl.textContent = t('Saved as {name}. If nothing was saved (some pages block downloads), use Copy instead.', { name: name });
  } catch (e) {
    msgEl.textContent = t('Downloads are blocked here: use Copy instead.');
  }
}

// ================================================================ CLOCK

const TC = { tick: null };

function clockSettings() {
  const v = $('tc').value;
  if (!v) return null;
  const [min, inc] = v.split('+').map(Number);
  return { base: min * 60000, inc: inc * 1000 };
}

// Start fresh clocks for a new live game (only when a time control is chosen)
function startClock() {
  const cs = clockSettings();
  T.clock = cs && T.opp ? { w: cs.base, b: cs.base, inc: cs.inc, running: T.node.pos().turn(), last: Date.now(), flag: null } : null;
  if (T.clock && !TC.tick) TC.tick = setInterval(tickClock, 200);
}

function stopClock() { T.clock = null; }

// The clock only runs at the end of the live line; looking back pauses it
function clockLive() {
  return T.clock && !T.clock.flag && T.mode !== 'puzzle' && T.mode !== 'drill' && !T.node.children.length && !T.node.pos().isOver();
}

function tickClock() {
  const c = T.clock;
  if (!c) return;
  const now = Date.now();
  if (clockLive() && c.running) {
    c[c.running] -= now - c.last;
    if (c[c.running] <= 0) {
      c[c.running] = 0;
      c.flag = c.running;
      bump();
      setStatus(c.flag === T.player ? t('You lost on time.') : t('Your opponent lost on time.'));
      render();
    }
  }
  c.last = now;
  renderClocks();
}

function clockMoved(mover) {
  const c = T.clock;
  if (!c || c.flag) return;
  c[mover] += c.inc;
  c.running = mover === 'w' ? 'b' : 'w';
  c.last = Date.now();
}

function fmtClock(ms) {
  const s = Math.ceil(ms / 1000), m = Math.floor(s / 60), r = s % 60;
  if (ms < 20000) return (ms / 1000).toFixed(1);
  return m + ':' + (r < 10 ? '0' : '') + r;
}

function renderClocks() {
  const c = T.clock, top = $('clock-top'), bottom = $('clock-bottom');
  if (!c || S.on) { top.hidden = bottom.hidden = true; return; }
  const me = T.flipped ? 'b' : 'w', them = me === 'w' ? 'b' : 'w';
  const show = (el, color) => {
    el.hidden = false;
    const running = clockLive() && c.running === color;
    el.className = 'clock' + (running ? ' run' : '') + (c[color] < 30000 ? ' low' : '');
    el.innerHTML = '<span>' + (color === 'w' ? t('White') : t('Black')) + (color === T.player ? ' (' + t('you') + ')' : '') +
      (c.flag === color ? ' - ' + t('out of time') : '') + '</span>' + fmtClock(c[color]);
  };
  show(top, them);
  show(bottom, me);
}

// ================================================================ EVAL GRAPH

// White's view of an engine result for 'mover': centipawns, mates as +-1000
function whitePov(cp, mate, mover) {
  let v = mate !== null && mate !== undefined ? (mate > 0 || mate === 0 ? 1000 : -1000) : cp;
  if (mate === 0) v = 1000;
  return mover === 'w' ? v : -v;
}

// values: list of numbers (or null) per ply, white's view in centipawns; marks: plies to highlight
function graphSVG(values, marks, current) {
  const n = values.length;
  if (n < 2 || values.every(v => v === null || v === undefined)) return '';
  const W = 600, H = 90, clip = v => Math.max(-500, Math.min(500, v));
  const x = i => (i / (n - 1)) * W, y = v => H / 2 - clip(v) / 500 * (H / 2 - 4);
  let d = '', area = '';
  values.forEach((v, i) => {
    if (v === null || v === undefined) return;
    d += (d ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1);
  });
  // White's share is the light area under the line, Black's share is the dark rest
  const seen = values.map((v, i) => (v === null || v === undefined ? -1 : i)).filter(i => i >= 0);
  area = 'M0 ' + H + 'L0 ' + y(values[seen[0]]).toFixed(1) + d.replace(/^M/, 'L') + 'L' + W + ' ' + y(values[seen[seen.length - 1]]).toFixed(1) + 'L' + W + ' ' + H + 'Z';
  const dots = (marks || []).filter(i => values[i] !== null && values[i] !== undefined)
    .map(i => '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(values[i]).toFixed(1) + '" r="5" fill="#d64545"/>').join('');
  const cur = current !== undefined && current !== null ? '<line x1="' + x(current) + '" x2="' + x(current) + '" y1="0" y2="' + H + '" stroke="#4a78a8" stroke-width="2"/>' : '';
  return '<svg class="graph" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="' + t('Evaluation graph') + '">' +
    '<rect width="' + W + '" height="' + H + '" fill="#2b2b2b"/>' +
    '<path d="' + area + '" fill="#f4f1ea"/>' +
    '<line x1="0" x2="' + W + '" y1="' + H / 2 + '" y2="' + H / 2 + '" stroke="#888" stroke-width="1"/>' +
    '<path d="' + d + '" fill="none" stroke="#b58863" stroke-width="2"/>' + cur + dots + '</svg>';
}

function renderGraph() {
  const line = [T.root].concat(pathTo(T.node));
  for (let n = T.node; n.children.length; n = n.children[0]) line.push(n.children[0]);
  const values = line.map(n => n.ev);
  const known = values.filter(v => v !== undefined).length;
  // Always there, so the board doesn't jump: half white, half black until there is something to show
  $('graph').innerHTML = known >= 2 ? graphSVG(values, [], line.indexOf(T.node)) : graphSVG([0, 0], []);
}

// ================================================================ PROGRESS

function stats() { return store.get('chesscoach.stats', { rules: [], puzzles: { tried: 0, solved: 0 }, endgames: {}, drills: {} }); }
function saveStats(s) { store.set('chesscoach.stats', s); }

function recordRules(rules, source) {
  if (!rules.length) return;
  const s = stats();
  rules.slice(0, 2).forEach(r => s.rules.push({ t: Date.now(), r: r, s: source }));
  if (s.rules.length > 3000) s.rules = s.rules.slice(-3000);
  saveStats(s);
}

function renderProgress() {
  const s = stats(), now = Date.now(), day = 86400000;
  const recent = {}, before = {};
  s.rules.forEach(e => {
    if (now - e.t <= 30 * day) recent[e.r] = (recent[e.r] || 0) + 1;
    else if (now - e.t <= 60 * day) before[e.r] = (before[e.r] || 0) + 1;
  });
  const top = Object.entries(recent).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const max = top.length ? top[0][1] : 1;
  $('pr-bars').innerHTML = top.length ? top.map(([id, n]) => {
    const was = before[id] || 0;
    const trend = was ? (n < was ? ' <span class="good">' + t('was {n}', { n: was }) + ' &#8595;</span>' : n > was ? ' <span class="bad">' + t('was {n}', { n: was }) + ' &#8593;</span>' : '') : '';
    return '<div class="bar"><div class="t"><i style="width:' + Math.round(100 * n / max) + '%"></i><span>' +
      esc(RULES[id] ? RULES[id].title : id) + trend + '</span></div><b>' + n + 'x</b></div>';
  }).join('') : '<span class="small">' + t('Nothing yet. Analyse games or play the trainer, and your most common mistakes show up here.') + '</span>';
  const eg = Object.values(s.endgames).filter(x => x.done).length;
  const dr = Object.values(s.drills);
  const drOk = dr.reduce((a, x) => a + x.ok, 0), drAll = dr.reduce((a, x) => a + x.ok + x.fail, 0);
  const pct = (n, of) => (of ? ' (' + Math.round(100 * n / of) + '%)' : '');
  $('pr-sum').innerHTML = [
    t('Puzzles solved: {n} of {total}', { n: s.puzzles.solved, total: s.puzzles.tried }) + pct(s.puzzles.solved, s.puzzles.tried),
    t('Endgames mastered: {n} of {total}', { n: eg, total: ENDGAMES.length }),
    t('Opening moves right: {n} of {total}', { n: drOk, total: drAll }) + pct(drOk, drAll)].map(esc).join('<br>');
}

// ================================================================ PUZZLES

const BOX_DAYS = [0, 1, 3, 7, 16, 35];

function puzzles() { return store.get('chesscoach.puzzles', []); }
function savePuzzles(list) { store.set('chesscoach.puzzles', list); }

// A moment (from the report or the trainer) becomes a puzzle
function addPuzzle(m, source) {
  if (!m.best) return false;
  const list = puzzles();
  const id = m.board.fen + ' ' + C.uciOf(m.best);
  if (list.some(p => p.id === id)) return false;
  list.push({
    id: id, fen: m.board.fen, best: C.uciOf(m.best), bestSan: m.best.san, played: m.played.san, label: m.label,
    cpBest: m.cpBefore, mateBest: m.mateBefore, line: m.pvBest.slice(0, 8), reply: m.pvAfter.slice(0, 6),
    rules: m.rules.slice(0, 3), color: m.color, source: source, added: Date.now(), box: 0, due: Date.now(),
  });
  savePuzzles(list);
  return true;
}

function startPuzzles(all, since) {
  const now = Date.now();
  const list = puzzles().filter(p => since ? p.added >= since : (all || p.due <= now)).sort((a, b) => since ? a.added - b.added : a.due - b.due);
  if (!list.length) { $('pz-total').textContent = t('No puzzles due. Come back later, or press Practise all.'); return; }
  T.pz = { queue: list.map(p => p.id), idx: 0 };
  showTab('play');
  loadPuzzle();
}

function currentPuzzle() { return T.pz && puzzles().find(p => p.id === T.pz.queue[T.pz.idx]); }

function loadPuzzle() {
  const p = currentPuzzle();
  if (!p) { endMode(t('Puzzles done for now.')); return; }
  loadLine(p.fen, [], p.color, 0);
  T.mode = 'puzzle';
  T.opp = false;
  T.pz.state = 'solve';
  T.pz.wrong = 0;
  T.pz.msg = '';
  render();
}

async function puzzleMove(mv) {
  const p = currentPuzzle();
  if (!p || T.pz.state !== 'solve') return;
  const pos = T.node.pos();
  T.sel = null;
  let ok = C.uciOf(mv) === p.best;
  if (!ok) {
    // Another move can be just as good: let the engine judge it
    T.pz.msg = t('Checking your move ...');
    render();
    const depth = Math.min(+$('cdepth').value, 14);
    const before = { cp: p.mateBest !== null && p.mateBest !== undefined ? 0 : p.cpBest, mate: p.mateBest === undefined ? null : p.mateBest, pv: p.line };
    const ap = pos.push(mv);
    const after = ap.isOver() ? null : await analyst.analyse(ap.fen, depth);
    if (currentPuzzle() !== p && (!currentPuzzle() || currentPuzzle().id !== p.id)) return;
    ok = C.moveLoss(pos, mv, before, after) < 4;
  }
  const s = stats();
  if (ok) {
    T.pz.state = 'right';
    s.puzzles.tried++;
    if (!T.pz.wrong) s.puzzles.solved++;
    saveStats(s);
    updatePuzzle(p.id, !T.pz.wrong);
    // show the move on the board
    const next = pos.push(mv);
    const child = new Node(T.node, next.last, next.fen);
    T.node.children.push(child);
    T.node = child;
    T.pz.msg = '';
  } else {
    T.pz.wrong++;
    T.pz.msg = t('{move} is not it.', { move: M(mv.san) }) + ' ' + t('Try again.');
  }
  render();
}

function updatePuzzle(id, firstTry) {
  const list = puzzles(), p = list.find(x => x.id === id);
  if (!p) return;
  p.box = firstTry ? Math.min(p.box + 1, BOX_DAYS.length - 1) : 0;
  p.due = Date.now() + (firstTry ? BOX_DAYS[p.box] : 1) * 86400000;
  savePuzzles(list);
}

function revealPuzzle() {
  const p = currentPuzzle();
  if (!p) return;
  T.pz.wrong++;
  const s = stats(); s.puzzles.tried++; saveStats(s);
  updatePuzzle(p.id, false);
  const pos = T.node.pos(), mv = pos.find(p.best);
  if (mv) {
    const next = pos.push(mv);
    const child = new Node(T.node, next.last, next.fen);
    T.node.children.push(child);
    T.node = child;
  }
  T.pz.state = 'shown';
  render();
}

function renderPuzzleCoach(box) {
  const p = currentPuzzle();
  if (!p) { box.innerHTML = ''; return; }
  const n = T.pz.queue.length, i = T.pz.idx + 1;
  let html = '<div class="mode"><b>' + esc(t('Puzzle {n} of {total}', { n: i, total: n })) + '</b> - ' +
    esc(p.source === 'report' ? t('from your game') : t('from the trainer')) + ', ' + esc(t('move {n}', { n: p.label.split(/\.+/)[0] })) + '. ' +
    (p.color === 'w' ? t('White to move') : t('Black to move')) + '.</div>';
  if (T.pz.state === 'solve') {
    html += '<h3>' + t('Find the better move') + '</h3><div class="small">' + esc(t('In the game {move} was played. Something better was there.', { move: M(p.played) })) + '</div>';
    if (T.pz.msg) html += '<p class="warn">' + esc(T.pz.msg) + '</p>';
    html += '<div class="row" style="margin-top:8px"><button id="pz-show">' + t('Show solution') + '</button><button id="pz-skip">' + t('Skip') + '</button></div>';
  } else {
    const start = new C.Pos(p.fen), best = start.find(p.best);
    html += T.pz.state === 'right' ? '<h3 class="good">' + (T.pz.wrong ? t('Found it') : t('Correct!')) + '</h3>' : '<h3 class="warn">' + t('The solution') + '</h3>';
    if (best) html += '<div class="exp"><div><b>' + t('Best') + '</b> ' + esc(C.sentence(best.san, C.describeMove(start, best, p.color))) + '</div>' +
      '<div><b>' + t('Line') + '</b> ' + esc(C.lineSan(start, p.line, 8)) + '</div><div><b>' + t('In the game') + '</b> ' + esc(M(p.played)) + '</div></div>';
    html += rulesHTML(p.rules, 3);
    html += '<div class="small">' + (T.pz.state === 'right' && !T.pz.wrong ? t('Comes back in {n} days.', { n: BOX_DAYS[Math.min(p.box, BOX_DAYS.length - 1)] }) : t('Comes back tomorrow.')) + '</div>';
    html += '<div class="row" style="margin-top:8px"><button id="pz-next" class="on">' + t('Next puzzle') + '</button><button id="pz-play">' + t('Play on from here') + '</button></div>';
  }
  html += '<div class="row" style="margin-top:6px"><button id="pz-stop">' + t('Stop puzzles') + '</button></div>';
  box.innerHTML = html;
  const on = (id, f) => { const b = $(id); if (b) b.onclick = f; };
  on('pz-show', revealPuzzle);
  on('pz-skip', () => { T.pz.idx++; loadPuzzle(); });
  on('pz-next', () => { T.pz.idx++; loadPuzzle(); });
  on('pz-play', () => { const n = T.node; T.mode = 'game'; T.pz = null; goto(n); playFromHere(); });
  on('pz-stop', () => endMode(t('Puzzles stopped.')));
}

function endMode(msg) {
  T.mode = 'game';
  T.pz = null; T.dr = null; T.eg = null;
  setStatus(msg || '');
  render();
}

// ================================================================ OPENING DRILLS

function repertoire() { return store.get('chesscoach.repertoire', []); }

// Results are stored as "Italian (w)"; show that in the chosen language
function drillName(key) {
  const m = /^(.*) \((w|b)\)$/.exec(key);
  if (!m) return key;
  const op = OPENINGS.find(o => o.name === m[1]);
  return (op ? op.title : t(m[1])) + ' (' + I18N.side(m[2]) + ')';
}

function drillSets() {
  const fams = [];
  OPENINGS.forEach(o => { if (fams.indexOf(o.family) < 0) fams.push(o.family); });
  return [{ id: 'rep', name: t('My repertoire (chosen openings)') }].concat(fams.map(f => ({ id: 'fam:' + f, name: t(f) })));
}

function startDrill() {
  const set = $('dr-set').value, color = $('dr-color').value;
  const lines = set === 'rep' ? OPENINGS.filter(o => repertoire().indexOf(o.name) >= 0) : OPENINGS.filter(o => 'fam:' + o.family === set);
  if (!lines.length) { $('dr-stats').textContent = t('Your repertoire is empty: add openings under Rules first.'); return; }
  T.dr = { lines: lines, color: color, msg: '', state: 'play', ok: 0, fail: 0 };
  loadLine(START, [], color, 0);
  T.mode = 'drill';
  T.opp = false;
  showTab('play');
  render();
  drillReply();
}

function drillPath() { return pathTo(T.node).map(n => n.mv.san.replace(/[+#]/g, '')); }

function drillCandidates(path) {
  return T.dr.lines.filter(o => o.moves.length > path.length && path.every((s, i) => s === o.moves[i].replace(/[+#]/g, '')));
}

// The computer plays a book reply, choosing among the lines that are still possible
function drillReply() {
  const d = T.dr;
  if (!d || T.mode !== 'drill') return;
  const pos = T.node.pos();
  if (pos.turn() === d.color) { render(); return; }
  const cands = drillCandidates(drillPath());
  if (!cands.length) { drillDone(); return; }
  const pick = cands[Math.floor(Math.random() * cands.length)];
  const san = pick.moves[drillPath().length];
  const mv = pos.moves().find(m => m.san.replace(/[+#]/g, '') === san.replace(/[+#]/g, ''));
  if (!mv) { drillDone(); return; }
  setTimeout(() => {
    if (T.mode !== 'drill') return;
    const next = T.node.pos().push(mv);
    const child = new Node(T.node, next.last, next.fen);
    T.node.children.push(child);
    T.node = child;
    if (!drillCandidates(drillPath()).length) drillDone(); else render();
  }, 300);
}

function drillMove(mv) {
  const d = T.dr;
  if (!d || d.state !== 'play') return;
  const path = drillPath(), san = mv.san.replace(/[+#]/g, '');
  const ok = drillCandidates(path).filter(o => o.moves[path.length].replace(/[+#]/g, '') === san);
  const s = stats();
  const key = (d.lines.length === 1 ? d.lines[0].name : d.lines[0].family) + ' (' + d.color + ')';
  s.drills[key] = s.drills[key] || { ok: 0, fail: 0 };
  T.sel = null;
  if (ok.length) {
    d.ok++; s.drills[key].ok++; saveStats(s);
    d.msg = '';
    const next = T.node.pos().push(mv);
    const child = new Node(T.node, next.last, next.fen);
    T.node.children.push(child);
    T.node = child;
    if (!drillCandidates(drillPath()).length) { drillDone(); return; }
    render();
    drillReply();
  } else {
    d.fail++; s.drills[key].fail++; saveStats(s);
    const book = drillCandidates(path);
    const moves = [...new Set(book.map(o => o.moves[path.length]))];
    const o = book[0];
    const ideas = o ? (d.color === 'w' ? o.white : o.black) : [];
    d.msg = t('{move} is not in the book here.', { move: M(mv.san) }) + ' ' + t('Book move: {moves}.', { moves: M(moves.join(' / ')) }) +
      (ideas.length ? ' ' + ideas[0] : '') + ' ' + t('Try again.');
    render();
  }
}

function drillDone() {
  const d = T.dr;
  if (!d) return;
  d.state = 'done';
  const sans = drillPath();
  d.reached = C.findOpening(sans, OPENINGS);
  render();
}

function renderDrillCoach(box) {
  const d = T.dr;
  let html = '<div class="mode"><b>' + t('Opening drill') + '</b> - ' +
    esc(t('You play {color}. Right: {ok}, missed: {fail}.', { color: I18N.side(d.color), ok: d.ok, fail: d.fail })) + '</div>';
  if (d.state === 'play') {
    html += '<h3>' + t('Your move') + '</h3><div class="small">' + t('Play the book move for your side.') + '</div>';
    if (d.msg) html += '<p class="warn">' + esc(d.msg) + '</p>';
    html += '<div class="row" style="margin-top:8px"><button id="dr-hint">' + t('Show book move') + '</button><button id="dr-stop">' + t('Stop drill') + '</button></div>';
  } else {
    const o = d.reached;
    html += '<h3 class="good">' + t('Line complete') + (o ? ': ' + esc(o.title) : '') + '</h3>';
    if (o) {
      const ideas = d.color === 'w' ? o.white : o.black;
      html += '<ul style="margin:4px 0 6px 18px;padding:0">' + ideas.map(i => '<li class="small">' + esc(i) + '</li>').join('') + '</ul>';
      if (o.traps.length) html += '<div class="small"><b>' + t('Watch out:') + '</b> ' + esc(o.traps[0]) + '</div>';
    }
    html += '<div class="row" style="margin-top:8px"><button id="dr-again" class="on">' + t('Next line') + '</button><button id="dr-play">' + t('Play on against the opponent') + '</button><button id="dr-stop">' + t('Stop drill') + '</button></div>';
  }
  box.innerHTML = html;
  const on = (id, f) => { const b = $(id); if (b) b.onclick = f; };
  on('dr-hint', () => {
    const path = drillPath(), moves = [...new Set(drillCandidates(path).map(o => o.moves[path.length]))];
    T.dr.msg = t('Book move: {moves}.', { moves: M(moves.join(' / ')) });
    render();
  });
  on('dr-again', startDrill);
  on('dr-play', () => { const n = T.node; T.mode = 'game'; T.dr = null; goto(n); playFromHere(); });
  on('dr-stop', () => endMode(t('Drill stopped.')));
}

// ================================================================ ENDGAMES

const ENDGAMES = [
  { name: 'Queen mate', fen: '8/8/8/4k3/8/8/8/3QK3 w - - 0 1', goal: 'win', side: 'w', tip: 'Box the king in with the queen a knight\'s jump away, bring your king, then mate on the edge. Watch for stalemate.' },
  { name: 'Rook mate', fen: '8/8/8/4k3/8/8/8/R3K3 w - - 0 1', goal: 'win', side: 'w', tip: 'Cut the king off with the rook, use opposition with your king, push the king to the edge rank by rank.' },
  { name: 'Two bishops mate', fen: '8/8/8/4k3/8/8/8/2B1KB2 w - - 0 1', goal: 'win', side: 'w', tip: 'The bishops side by side form a wall. Drive the king to a corner with your king\'s help.' },
  { name: 'King in front of the pawn', fen: '4k3/8/4K3/4P3/8/8/8/8 w - - 0 1', goal: 'win', side: 'w', tip: 'With your king on the 6th rank in front of the pawn, it wins whoever is to move.' },
  { name: 'Opposition: win it', fen: '8/8/4k3/8/4K3/4P3/8/8 b - - 0 1', goal: 'win', side: 'w', tip: 'Black has to give way. Keep the opposition and step to a key square (d5, e5, f5) before pushing.' },
  { name: 'Opposition: hold the draw', fen: '8/8/4k3/8/4K3/4P3/8/8 w - - 0 1', goal: 'draw', side: 'b', tip: 'Keep the opposition: when his king steps sideways, mirror it. Retreat straight back, not to the side.' },
  { name: 'Outside passed pawn', fen: '8/5kpp/8/8/8/8/P4KPP/8 w - - 0 1', goal: 'win', side: 'w', tip: 'Push the a-pawn to drag his king away, then eat his kingside pawns with yours.' },
  { name: 'Queen against pawn on the 7th', fen: '8/8/8/8/8/K7/1pk5/7Q w - - 0 1', goal: 'win', side: 'w', tip: 'Check from the side or the front to force his king in front of the pawn, then gain a move to bring your king.' },
  { name: 'Lucena: build a bridge', fen: '3K4/3P1k2/8/8/8/8/2r5/4R3 w - - 0 1', goal: 'win', side: 'w', tip: 'Cut his king off by a file, bring your rook to the 4th rank, walk your king out, block the checks with the rook.' },
  { name: 'Philidor: third-rank defence', fen: '4k3/7R/8/3KP3/8/8/r7/8 b - - 0 1', goal: 'draw', side: 'b', tip: 'Rook on your 3rd rank (the 6th) until the pawn advances, then check from behind. Keep your king in front of the pawn.' },
  { name: 'Bishop and knight mate (hard)', fen: '8/8/8/4k3/8/8/8/2B1KN2 w - - 0 1', goal: 'win', side: 'w', tip: 'Mate only works in a corner of your bishop\'s colour. Drive the king there; the W-manoeuvre of the knight helps. 50 moves max.' },
];

function startEndgame(i) {
  const e = ENDGAMES[i];
  loadLine(e.fen, [], e.side, 0);
  T.mode = 'endgame';
  T.eg = { i: i, state: 'play' };
  T.opp = true;
  showTab('play');
  setStatus('');
  startClock();
  render();
  maybeEngineMove();
}

function endgameCheck() {
  const eg = T.eg;
  if (!eg || eg.state !== 'play') return;
  const e = ENDGAMES[eg.i], pos = T.node.pos(), plies = pathTo(T.node).length;
  let result = null;
  if (pos.isCheckmate()) result = pos.turn() === e.side ? 'lost' : 'won';
  else if (pos.isOver()) result = e.goal === 'draw' ? 'held' : 'drawn';
  else if (e.goal === 'draw' && plies >= 60) result = 'held';
  else if (e.goal === 'win' && plies >= 120) result = 'drawn';
  if (!result) return;
  eg.state = result;
  const success = result === 'won' || result === 'held';
  const s = stats();
  s.endgames[e.name] = s.endgames[e.name] || { done: false, tries: 0 };
  s.endgames[e.name].tries++;
  if (success) s.endgames[e.name].done = true;
  saveStats(s);
}

function endgameBanner() {
  const eg = T.eg, e = ENDGAMES[eg.i];
  const goal = e.goal === 'win' ? t('Win: deliver mate') : t('Hold the draw for 30 moves');
  const res = { won: '<b class="good">' + t('Mate! Well done.') + '</b>', held: '<b class="good">' + t('Held! That is a draw.') + '</b>',
    lost: '<b class="bad">' + t('Mated. Try again.') + '</b>', drawn: '<b class="bad">' + t('This became a draw: the win slipped away. Try again.') + '</b>' }[eg.state] || '';
  return '<div class="mode"><b>' + esc(t(e.name)) + '</b> - ' + goal + '<div class="small">' + esc(M(t(e.tip))) + '</div>' + (res ? '<div>' + res + '</div>' : '') +
    '<div class="row" style="margin-top:6px"><button id="eg-retry">' + t('Restart') + '</button><button id="eg-stop">' + t('Stop') + '</button></div></div>';
}

function renderEndgames() {
  const s = stats();
  $('eg-list').innerHTML = ENDGAMES.map((e, i) => {
    const st = s.endgames[e.name];
    return '<div class="row"><button data-eg="' + i + '">' + esc(t(e.name)) + ' <span class="small">(' + (e.goal === 'win' ? t('win') : t('draw')) + ')</span></button>' +
      '<span class="small">' + (st && st.done ? '<span class="good">' + t('done') + '</span>' : st ? st.tries + 'x' : '') + '</span></div>';
  }).join('');
}

// ================================================================ TRAIN TAB

function renderTrain() {
  const list = puzzles(), now = Date.now();
  const due = list.filter(p => p.due <= now).length;
  $('pz-due').textContent = due;
  $('pz-total').textContent = t('due now, {n} in total', { n: list.length });
  const sel = $('dr-set');
  if (!sel.options.length) sel.innerHTML = drillSets().map(s => '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>').join('');
  const d = stats().drills, keys = Object.keys(d);
  $('dr-stats').textContent = keys.length ? t('Drilled:') + ' ' + keys.map(k => drillName(k) + ' ' + d[k].ok + '/' + (d[k].ok + d[k].fail)).join(', ') : '';
  renderEndgames();
  renderProgress();
}

function wireTrain() {
  $('tab-train').onclick = () => showTab('train');
  $('pz-start').onclick = () => startPuzzles(false);
  $('pz-all').onclick = () => startPuzzles(true);
  $('dr-start').onclick = startDrill;
  $('eg-list').addEventListener('click', e => { const b = e.target.closest('[data-eg]'); if (b) startEndgame(+b.dataset.eg); });
  $('tc').onchange = () => { store.set('chesscoach.tc', $('tc').value); startClock(); render(); };
}

// ================================================================ CHESS.COM IMPORT

async function fetchJSON(url) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (r.status === 404 || r.status === 410 || r.status === 429) { const e = new Error('HTTP ' + r.status); e.code = r.status; throw e; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

const DRAW_RESULTS = ['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient'];

function importMsg(text) { $('imp-msg').textContent = text; }

function importError(e, user) {
  if (e.code === 404 || e.code === 410) importMsg(t('chess.com does not know the username "{user}".', { user: user }));
  else if (e.code === 429) importMsg(t('chess.com asks to slow down (too many requests). Try again in a minute.'));
  else if (window.SF_URL) {
    importMsg(t('This web page may not contact chess.com. Use the app or the downloaded Chess coach.html, or the PGN route (see the help).'));
    showHelp('report');
  } else importMsg(t('Could not reach chess.com ({error}). Try again later, or use the PGN route (see the help).', { error: e.message || '-' }));
  $('imp-go').disabled = false;
}

async function importChessCom() {
  const user = $('rep-player').value.trim().toLowerCase();
  if (!user) { importMsg(t('Fill in your chess.com username first.')); return; }
  if (reportRunning) return;
  const want = +$('imp-n').value, type = $('imp-type').value;
  const lossesOnly = $('imp-losses').checked, onlyNew = $('imp-new').checked;
  const seen = new Set(store.get('chesscoach.imported', []));
  $('imp-go').disabled = true;
  importMsg(t('Asking chess.com for the games of {user} ...', { user: user }));
  let archives;
  try {
    archives = (await fetchJSON('https://api.chess.com/pub/player/' + encodeURIComponent(user) + '/games/archives')).archives || [];
  } catch (e) { importError(e, user); return; }

  // Newest months first, at most a year back
  const picked = [];
  for (let i = archives.length - 1; i >= 0 && picked.length < want && archives.length - i <= 12; i--) {
    let month;
    try { month = await fetchJSON(archives[i]); } catch (e) { importError(e, user); return; }
    const games = (month.games || []).filter(g => g.rules === 'chess' && g.pgn && (type === 'all' || g.time_class === type))
      .sort((a, b) => b.end_time - a.end_time);
    for (const g of games) {
      if (picked.length >= want) break;
      const mine = g.white && g.white.username.toLowerCase() === user ? g.white
        : g.black && g.black.username.toLowerCase() === user ? g.black : null;
      if (!mine) continue;
      if (lossesOnly && (mine.result === 'win' || DRAW_RESULTS.indexOf(mine.result) >= 0)) continue;
      if (onlyNew && seen.has(g.url)) continue;
      picked.push(g);
    }
    importMsg(t('Games found so far: {n}', { n: picked.length }));
  }
  if (!picked.length) {
    importMsg(t('No games found with these settings.') + (onlyNew ? ' ' + t('Untick "Only new games" to analyse earlier ones again.') : ''));
    $('imp-go').disabled = false;
    return;
  }
  $('rep-pgn').value = picked.map(g => g.pgn.trim()).join('\n\n');
  importMsg(t('Games imported from chess.com: {n}. Analysing ...', { n: picked.length }));
  await runReport();
  picked.forEach(g => seen.add(g.url));
  store.set('chesscoach.imported', Array.from(seen).slice(-3000));
  importMsg(t('Imported and analysed: {n}', { n: picked.length }));
  $('imp-go').disabled = false;
}

// ================================================================ LANGUAGE AND HELP

let BASE_RULES = [], BASE_OPENINGS = [];
let staticTexts = [];     // [node, attribute or null, English text]

function openingTitle(name) {
  const o = OPENINGS.find(x => x.name === name);
  return o ? o.title : name;
}

// Remember the English texts in the page itself, before anything is drawn
function collectTexts() {
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const n = walk.currentNode, text = n.nodeValue.replace(/\s+/g, ' ').trim();
    if (/[A-Za-z]{2}/.test(text) && !/SCRIPT|STYLE/.test(n.parentNode.tagName)) staticTexts.push([n, null, text]);
  }
  document.querySelectorAll('[placeholder],[aria-label]').forEach(el => ['placeholder', 'aria-label'].forEach(a => {
    const v = el.getAttribute(a);
    if (v && /[A-Za-z]{3}/.test(v) && v[0] !== '[') staticTexts.push([el, a, v]);
  }));
}

function applyLanguage() {
  document.documentElement.lang = I18N.lang;
  staticTexts.forEach(([n, attr, text]) => { if (attr) n.setAttribute(attr, t(text)); else n.nodeValue = ' ' + t(text) + ' '; });
  const pack = I18N.pack();
  RULE_LIST = BASE_RULES.map(r => {
    const x = (pack && pack.rules[r.id]) || [r.title, r.advice];
    return Object.assign({}, r, { title: M(x[0]), advice: M(x[1]) });
  });
  RULES = {};
  RULE_LIST.forEach(r => { RULES[r.id] = r; });
  OPENINGS = BASE_OPENINGS.map(o => {
    const x = (pack && pack.openings[o.name]) || { title: o.name, white: o.white, black: o.black, traps: o.traps };
    return Object.assign({}, o, { title: M(x.title), white: x.white.map(M), black: x.black.map(M), traps: x.traps.map(M) });
  });
  $('level').innerHTML = LEVELS.map((l, i) => '<option value="' + i + '">' + esc(levelName(l)) + '</option>').join('');
  $('level').value = T.level;
  const set = $('dr-set').value;
  $('dr-set').innerHTML = drillSets().map(s => '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>').join('');
  if (set) $('dr-set').value = set;
}

function changeLanguage(lang) {
  I18N.lang = lang;
  store.set('chesscoach.lang', lang);
  $('flag').innerHTML = flagSVG(lang);
  applyLanguage();
  // Messages of the moment were made in the old language: drop them
  setStatus('');
  if (T.pz) T.pz.msg = '';
  if (T.dr) T.dr.msg = '';
  ['imp-msg', 'pgn-msg', 'su-err'].concat(reportRunning ? [] : ['rep-status']).forEach(id => { $(id).textContent = ''; });
  $('maia-box').dataset.asked = '';
  render();
  renderTrain();
  renderRules();
  if (REPORT_GAMES.length) renderReport();
}

// Help for one tab, with the same closing part everywhere
function showHelp(tab) {
  const steps = list => '<ol>' + list.map(x => '<li>' + esc(x) + '</li>').join('') + '</ol>';
  const link = url => '<a href="' + url + '">' + esc(url.replace('https://', '')) + '</a>';
  const h = x => '<h3>' + x + '</h3>', p = (...x) => x.map(y => '<p>' + y + '</p>').join('');
  const help = {
    play: () =>
      h(t('Playing against the coach')) +
      p(t('Under Play you choose an opponent and play. The coach explains every move of yours and tells you when your opponent makes a mistake. The human-like opponents make human mistakes; good for practice.'),
        t('Take a move back and try something else: both lines are kept.')) +
      h(t('The board')) +
      p(t('The bar above the board shows how the game goes: light is White\'s share, dark is Black\'s.'),
        t('A black outline marks a square you missed: the better move went there.'),
        t('The yin-yang button shows which squares are attacked. Tap once: grey circles for your pieces. Twice: white circles for your opponent as well. Three times: only your opponent. Four times: off.')),
    train: () =>
      h(t('Puzzles from your mistakes')) +
      p(t('Every mistake from Analyse and from your trainer games becomes a puzzle: find the better move. Solved ones come back after 1, 3, 7, 16 and 35 days; missed ones come back tomorrow.'),
        t('Start with Analyse: import a few of your games, and your first puzzles are ready here.')) +
      h(t('Opening drills')) +
      p(t('Play your side of the opening; the computer varies the book replies. When you leave the book, you see the book move and its idea. Choose openings under Rules to build your repertoire.')) +
      h(t('Endgame drills')) +
      p(t('Against full-strength Stockfish. Win the won ones, hold the drawn ones.')) +
      h(t('Your progress')) +
      p(t('Under your progress you see which rules keep coming back in your mistakes. That is what to work on.')),
    report: () =>
      h(t('Learn from your own chess.com games')) +
      (window.SF_URL ? p(t('This web page may not contact chess.com. Steps 1 to 5 work in the app and in the downloaded Chess coach.html; here you use the PGN route below.')) : '') +
      steps([
        t('Open Analyse.'),
        t('Type your chess.com username. You do not need a password: the app only reads games that are already public.'),
        t('Choose how many games and which type. Rapid is 10 minutes or more per player.'),
        t('Press Import and analyse. The coach goes through every game; a game takes a few seconds up to a minute.'),
        t('Press Train these mistakes now. Every mistake is a puzzle: find the better move.'),
      ]) +
      p(t('Next time, leave Only new games ticked: then you only get games the coach has not seen yet.')) +
      h(t('The PGN route: any game, from any site')) +
      steps([
        t('Open the game on chess.com and choose Share, then PGN, and copy the text. On lichess: open the game and choose Share and export.'),
        t('Paste it under Analyse and fill in your username.'),
        t('Press Analyse.'),
      ]) +
      p(t('Games may be written with the piece letters of another language (Pf3, Sf3, Cf3): the app recognises them by itself.')),
    rules: () =>
      h(t('Rules')) +
      p(t('Here are all the rules and openings of the coach. Search for a word, such as fork or Najdorf.'),
        t('Rules marked auto are recognised by the coach in your games. The others are general advice.'),
        t('Press Add to repertoire at an opening, and you can practise it under Train.')),
  };
  $('help-body').innerHTML = help[tab]() +
    h(t('About this app')) +
    p('<b>Chess Coach</b> - ' + t('Version {n}', { n: VERSION }),
      t('Free software under the GNU General Public License, version 3. You may use it, share it and change it; whoever passes it on also passes on the source code. There is no warranty.') + ' ' + link('https://www.gnu.org/licenses/gpl-3.0.html'),
      t('The complete source code is on GitHub:') + ' ' + link('https://github.com/PGTBoos/ChessCoach'),
      t('Your games, puzzles and progress stay on this device. Only the import contacts the internet: it asks chess.com for your public games. This app is not made by or connected to chess.com.')) +
    '<p class="small">Stockfish.js 10 (GPL 3) ' + link('https://github.com/nmrugg/stockfish.js') + ' - Maia (GPL 3) ' + link('https://github.com/CSSLab/maia-chess') +
    ' - chess.js (BSD 2-Clause, Jeff Hlywa) ' + link('https://github.com/jhlywa/chess.js') + ' - ' + t('Piece drawings') + ': Colin M.L. Burnett (GPL)</p>';
  $('help-dialog').showModal();
  $('help-dialog').scrollTop = 0;
}

// Drawn, because Windows has no flag emoji; the list itself uses the emoji
const FLAGS = {
  en: { emoji: '\u{1F1EC}\u{1F1E7}', svg: '<path fill="#012169" d="M0 0h24v16H0z"/><path stroke="#fff" stroke-width="3.2" d="M0 0l24 16M24 0L0 16"/><path stroke="#c8102e" stroke-width="1.4" d="M0 0l24 16M24 0L0 16"/><path stroke="#fff" stroke-width="5.4" d="M12 0v16M0 8h24"/><path stroke="#c8102e" stroke-width="3.2" d="M12 0v16M0 8h24"/>' },
  nl: { emoji: '\u{1F1F3}\u{1F1F1}', svg: '<path fill="#fff" d="M0 0h24v16H0z"/><path fill="#ae1c28" d="M0 0h24v5.33H0z"/><path fill="#21468b" d="M0 10.67h24V16H0z"/>' },
  de: { emoji: '\u{1F1E9}\u{1F1EA}', svg: '<path fill="#111" d="M0 0h24v5.33H0z"/><path fill="#d00" d="M0 5.33h24v5.34H0z"/><path fill="#ffce00" d="M0 10.67h24V16H0z"/>' },
  no: { emoji: '\u{1F1F3}\u{1F1F4}', svg: '<path fill="#ba0c2f" d="M0 0h24v16H0z"/><path stroke="#fff" stroke-width="4" d="M8 0v16M0 8h24"/><path stroke="#00205b" stroke-width="2" d="M8 0v16M0 8h24"/>' },
  es: { emoji: '\u{1F1EA}\u{1F1F8}', svg: '<path fill="#aa151b" d="M0 0h24v16H0z"/><path fill="#f1bf00" d="M0 4h24v8H0z"/>' },
};
function flagSVG(lang) { return '<svg width="24" height="16" viewBox="0 0 24 16">' + FLAGS[lang].svg + '</svg>'; }

function wireLanguage() {
  $('lang').innerHTML = Object.keys(I18N.LANGS).map(l => '<option value="' + l + '">' + FLAGS[l].emoji + ' ' + I18N.LANGS[l] + '</option>').join('');
  $('lang').value = I18N.lang;
  $('flag').innerHTML = flagSVG(I18N.lang);
  // 0 off, 1 my squares, 2 mine and his, 3 only his
  T.fields = +store.get('chesscoach.fields', 0) || 0;
  $('b-fields').classList.toggle('on', T.fields > 0);
  $('b-fields').onclick = () => {
    // From another tab: go to the board first, and never switch it off unseen
    const onBoard = !$('view-play').hidden;
    T.fields = onBoard ? (T.fields + 1) % 4 : T.fields || 1;
    store.set('chesscoach.fields', T.fields);
    $('b-fields').classList.toggle('on', T.fields > 0);
    if (!onBoard) showTab('play');
    render();
  };
  $('lang').onchange = () => changeLanguage($('lang').value);
  $('b-help').onclick = () => showHelp(['play', 'train', 'report', 'rules'].find(x => !$('view-' + x).hidden));
  $('imp-help').onclick = () => showHelp('report');
}

// ================================================================ wiring

function showTab(name) {
  ['play', 'train', 'report', 'rules'].forEach(t => {
    $('view-' + t).hidden = t !== name;
    $('tab-' + t).classList.toggle('on', t === name);
  });
  if (name === 'rules' && !$('rules-out').innerHTML) renderRules();
  if (name === 'train') renderTrain();
  // The first visit explains how the import works
  if (name === 'report' && !store.get('chesscoach.helped', false)) { store.set('chesscoach.helped', true); showHelp('report'); }
}

function wire() {
  $('tab-play').onclick = () => showTab('play');
  $('tab-report').onclick = () => showTab('report');
  $('tab-rules').onclick = () => showTab('rules');

  $('board').addEventListener('click', onBoardClick);
  $('promo').addEventListener('click', e => {
    const b = e.target.closest('button[data-p]');
    const opts = T.promo;
    T.promo = null;
    const mv = b && opts.find(m => m.promotion === b.dataset.p);
    if (mv) playMove(mv, true); else { T.sel = null; render(); }
  });
  $('b-new-w').onclick = () => newGame('w');
  $('b-new-b').onclick = () => newGame('b');
  $('b-takeback').onclick = takeBack;
  $('b-hint').onclick = hint;
  $('b-opp').onclick = () => { T.opp = !T.opp; bump(); setStatus(T.opp ? t('Opponent is on.') : t('Opponent is off: you move both sides.')); render(); maybeEngineMove(); };
  $('b-here').onclick = playFromHere;
  $('b-flip').onclick = () => { T.flipped = !T.flipped; render(); };
  $('b-save').onclick = savePoint;
  $('b-pgn').onclick = () => { $('pgn-text').value = exportPGN(); $('pgn-msg').textContent = ''; $('pgn-dialog').showModal(); };
  $('b-first').onclick = () => goto(T.root);
  $('b-prev').onclick = () => { if (T.node.parent) goto(T.node.parent); };
  $('b-next').onclick = () => { if (T.node.children.length) goto(T.node.children[0]); };
  $('b-last').onclick = () => { let n = T.node; while (n.children.length) n = n.children[0]; goto(n); };
  $('points').onclick = e => {
    const o = e.target.closest('[data-open]'), d = e.target.closest('[data-del]');
    if (o) openPoint(+o.dataset.open); else if (d) deletePoint(+d.dataset.del);
  };

  const sel = $('level');
  sel.onchange = () => { T.level = +sel.value; store.set('chesscoach.level', T.level); $('maia-box').dataset.asked = ''; render(); maybeEngineMove(); };

  $('pgn-load').onclick = () => {
    const raw = $('pgn-text').value.trim();
    if (/^[rnbqkpRNBQKP1-8]+(\/[rnbqkpRNBQKP1-8]+){7}\s+[wb]\b/.test(raw)) {   // a FEN: open it in the setup editor
      $('pgn-dialog').close();
      startSetup();
      fenToSetup(raw);
      render();
      return;
    }
    const games = parsePGNs($('pgn-text').value);
    if (!games.length) { $('pgn-msg').textContent = t('No game found in that text.'); return; }
    const g = games[0];
    loadLine(g.start, g.ucis, 'w', g.ucis.length);
    T.opp = false;
    setStatus(t('Loaded {white} - {black}. Step back, then press Play from here.', { white: g.headers.White || '?', black: g.headers.Black || '?' }));
    $('pgn-dialog').close();
    render();
  };
  $('pgn-copy').onclick = () => {
    const text = exportPGN();
    $('pgn-text').value = text;
    $('pgn-text').select();
    const ok = () => { $('pgn-msg').textContent = t('Copied, with all variations.'); };
    try { navigator.clipboard.writeText(text).then(ok, () => { $('pgn-msg').textContent = t('Select the text above and copy it.'); }); }
    catch (e) { $('pgn-msg').textContent = t('Select the text above and copy it.'); }
  };
  $('pgn-save').onclick = () => {
    const text = exportPGN();
    $('pgn-text').value = text;
    downloadText('chess-coach-game.pgn', text, $('pgn-msg'));
  };
  wireSetup();
  wireTrain();
  wireLanguage();
  // One handler for the whole coach panel: its buttons are redrawn often
  $('coach').addEventListener('click', e => {
    if (e.target.closest('#reveal') && T.his) { T.his.revealed = true; render(); }
  });
  $('tc').value = store.get('chesscoach.tc', '');
  const readFile = (input, target, after) => input.addEventListener('change', () => {
    const f = input.files[0];
    if (!f) return;
    f.text().then(t => { $(target).value = t; if (after) after(); });
  });
  readFile($('pgn-file'), 'pgn-text');
  readFile($('rep-file'), 'rep-pgn');

  $('rep-go').onclick = runReport;
  $('imp-go').onclick = importChessCom;
  $('rep-sample').onclick = () => { $('rep-pgn').value = SAMPLE; runReport(); };
  $('rep-out').addEventListener('click', e => {
    const b = e.target.closest('[data-train]');
    if (b) { const [gi, mi] = b.dataset.train.split(':').map(Number); practise(gi, mi); }
  });
  $('rules-q').addEventListener('input', renderRules);
  $('rules-out').addEventListener('click', e => {
    const b = e.target.closest('[data-op]'), st = e.target.closest('[data-star]');
    if (b) playOpening(+b.dataset.op);
    if (st) {
      const name = OPENINGS[+st.dataset.star].name, rep = repertoire(), i = rep.indexOf(name);
      if (i >= 0) rep.splice(i, 1); else rep.push(name);
      store.set('chesscoach.repertoire', rep);
      renderRules();
    }
  });

  document.addEventListener('keydown', e => {
    if ($('view-play').hidden || S.on || T.mode === 'puzzle' || T.mode === 'drill' || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    if (e.key === 'ArrowLeft') $('b-prev').click();
    else if (e.key === 'ArrowRight') $('b-next').click();
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      let n = T.node;
      while (n.parent && n.parent.children.length < 2) n = n.parent;
      if (!n.parent) return;
      const sibs = n.parent.children, i = sibs.indexOf(n) + (e.key === 'ArrowUp' ? -1 : 1);
      if (i >= 0 && i < sibs.length) { e.preventDefault(); goto(sibs[i]); }
    }
  });
}

// State that survives a page reload while someone is playing
function snapshot() {
  return { start: T.root.fen, moves: pathTo(T.node).map(n => C.uciOf(n.mv)), player: T.player, opp: T.opp, flipped: T.flipped };
}

async function start(data) {
  let langs;
  [BASE_RULES, BASE_OPENINGS, PIECES, window.MAIA_POLICY, window.MAIA_CONV_MAP, langs] = await Promise.all([
    loadJSON('rules-data', 'rules.json').then(d => d.rules),
    loadJSON('openings-data', 'openings.json').then(d => d.openings),
    loadJSON('pieces-data', 'pieces.json'),
    loadJSON('maia-policy-data', 'maia_policy.json'),
    loadJSON('maia-convmap-data', 'maia_convmap.json'),
    loadJSON('langs-data', 'langs.json'),
  ]);
  I18N.setData(langs);
  I18N.lang = store.get('chesscoach.lang', null) || I18N.detect();
  collectTexts();
  T.level = Math.min(store.get('chesscoach.level', 3), LEVELS.length - 1);
  const savedPlayer = store.get('chesscoach.player', null);
  if (savedPlayer) $('rep-player').value = savedPlayer;
  applyLanguage();
  wire();

  player = makeEngine();
  analyst = makeEngine();
  // A remembered human-like level without its network here would leave the opponent silent
  if (LEVELS[T.level].maia) {
    maiaNet(LEVELS[T.level].maia).then(net => {
      if (net) return;
      T.level = 3;
      $('level').value = T.level;
      store.set('chesscoach.level', T.level);
      setStatus(t('The human-like opponent needs its network file on this page; switched to a Stockfish level.'));
      render();
      maybeEngineMove();
    });
  }
  analyst.ready.then(() => { if (!T.thinking && T.status === t('Starting engine...')) setStatus(''); render(); });

  if (data && data.moves) {
    loadLine(data.start, data.moves, data.player, data.moves.length);
    T.opp = data.opp !== false;
    T.flipped = !!data.flipped;
    render();
    maybeEngineMove();
  } else {
    newGame('w');
    setStatus(t('Starting engine...'));
    render();
  }
  if (window.claude && window.claude.hot) window.claude.hot.snapshot(snapshot);
}

const hot = window.claude && window.claude.hot;
if (window.ChessApp) {
  // Android may close the app in the background: keep the current game and continue it later
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && T.root && T.mode === 'game') store.set('chesscoach.current', snapshot());
  });
  start(store.get('chesscoach.current', {}));
} else if (hot && hot.ready) hot.ready(start); else start(hot && hot.data ? hot.data : {});
}
