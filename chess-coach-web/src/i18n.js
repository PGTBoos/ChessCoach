/*
 * i18n.js - languages.
 *
 *   I18N.t('Take back')                     text on screen, in the chosen language
 *   I18N.t('Found {n} games', {n: 3})       the same, with values filled in
 *   I18N.san('Nf3')                         move with local piece letters (Pf3, Sf3, Cf3)
 *   I18N.form('his', 'n')                   "his knight", with the right grammar
 *
 * The English text is the key. Translations are in langs.json, which build.py
 * makes from the files in src/lang. A missing translation shows the English text.
 *
 * To add a language: add it to LANGS, LETTERS, SIDES and FORMS below and
 * put xx.ui.json, xx.rules.txt and xx.openings.txt in src/lang.
 */
(function (root) {
  'use strict';

  const LANGS = { en: 'English', nl: 'Nederlands', de: 'Deutsch', no: 'Norsk', es: 'Español' };

  // Piece letters on screen. PGN files always use the English letters.
  const LETTERS = {
    en: { K: 'K', Q: 'Q', R: 'R', B: 'B', N: 'N' },
    nl: { K: 'K', Q: 'D', R: 'T', B: 'L', N: 'P' },
    de: { K: 'K', Q: 'D', R: 'T', B: 'L', N: 'S' },
    no: { K: 'K', Q: 'D', R: 'T', B: 'L', N: 'S' },
    es: { K: 'R', Q: 'D', R: 'T', B: 'A', N: 'C' },
  };

  // The colors as used inside a sentence: "you play white"
  const SIDES = {
    en: { w: 'White', b: 'Black' },
    nl: { w: 'wit', b: 'zwart' },
    de: { w: 'Weiß', b: 'Schwarz' },
    no: { w: 'hvit', b: 'svart' },
    es: { w: 'blancas', b: 'negras' },
  };

  // Order in every list: pawn, knight, bishop, rook, queen, king
  const ORDER = 'pnbrqk';
  const list = (prefix, words) => words.split(' ').map(w => prefix + w);

  /*
   * your / his : object of the sentence ("takes his knight")
   * Your       : start of a sentence ("Your knight ... is attacked")
   * byHis      : after "by" ("by his knight")
   * the        : "develops the knight", "pins it to the queen"
   * a          : "promotes to a queen"
   */
  const FORMS = {
    en: {
      your: list('your ', 'pawn knight bishop rook queen king'),
      his: list('his ', 'pawn knight bishop rook queen king'),
      Your: list('Your ', 'pawn knight bishop rook queen king'),
      the: list('the ', 'pawn knight bishop rook queen king'),
      a: list('a ', 'pawn knight bishop rook queen king'),
    },
    nl: {
      your: list('je ', 'pion paard loper toren dame koning'),
      his: list('zijn ', 'pion paard loper toren dame koning'),
      Your: list('Je ', 'pion paard loper toren dame koning'),
      the: ['de pion', 'het paard', 'de loper', 'de toren', 'de dame', 'de koning'],
      a: list('een ', 'pion paard loper toren dame koning'),
    },
    de: {
      your: ['deinen Bauern', 'deinen Springer', 'deinen Läufer', 'deinen Turm', 'deine Dame', 'deinen König'],
      his: ['seinen Bauern', 'seinen Springer', 'seinen Läufer', 'seinen Turm', 'seine Dame', 'seinen König'],
      Your: ['Dein Bauer', 'Dein Springer', 'Dein Läufer', 'Dein Turm', 'Deine Dame', 'Dein König'],
      byHis: ['seinem Bauern', 'seinem Springer', 'seinem Läufer', 'seinem Turm', 'seiner Dame', 'seinem König'],
      the: ['den Bauern', 'den Springer', 'den Läufer', 'den Turm', 'die Dame', 'den König'],
      a: ['einen Bauern', 'einen Springer', 'einen Läufer', 'einen Turm', 'eine Dame', 'einen König'],
    },
    no: {
      your: ['bonden din', 'springeren din', 'løperen din', 'tårnet ditt', 'dronningen din', 'kongen din'],
      his: list('', 'bonden springeren løperen tårnet dronningen kongen').map(w => w + ' hans'),
      Your: ['Bonden din', 'Springeren din', 'Løperen din', 'Tårnet ditt', 'Dronningen din', 'Kongen din'],
      the: list('', 'bonden springeren løperen tårnet dronningen kongen'),
      a: ['en bonde', 'en springer', 'en løper', 'et tårn', 'en dronning', 'en konge'],
    },
    es: {
      your: list('tu ', 'peón caballo alfil torre dama rey'),
      his: list('su ', 'peón caballo alfil torre dama rey'),
      Your: list('Tu ', 'peón caballo alfil torre dama rey'),
      the: ['el peón', 'el caballo', 'el alfil', 'la torre', 'la dama', 'el rey'],
      a: ['un peón', 'un caballo', 'un alfil', 'una torre', 'una dama', 'un rey'],
    },
  };

  let lang = 'en';
  let data = {};      // langs.json: { nl: { ui, rules, openings }, ... }

  function t(text, values) {
    let s = (data[lang] && data[lang].ui && data[lang].ui[text]) || text;
    if (values) s = s.replace(/\{(\w+)\}/g, (all, k) => (values[k] === undefined ? all : values[k]));
    return s;
  }

  function form(kind, piece) {
    const f = FORMS[lang];
    return (f[kind] || f.his)[ORDER.indexOf(piece)];
  }

  // Piece letters in a move or in a text with moves: Nf3, Nbd7-b6, Rxc3, e8=Q
  function san(text) {
    if (lang === 'en' || !text) return text;
    const L = LETTERS[lang];
    return String(text)
      .replace(/(^|[^A-Za-z])([KQRBN])(?=[a-h]?[1-8]?x?[a-h][1-8])/g, (all, before, p) => before + L[p])
      .replace(/=([QRBN])/g, (all, p) => '=' + L[p]);
  }

  // The language of the phone or browser, English when we don't have it
  function detect() {
    const wanted = (typeof navigator !== 'undefined' && (navigator.languages || [navigator.language])) || [];
    for (const w of wanted) {
      const code = String(w).slice(0, 2).toLowerCase();
      if (code === 'nb' || code === 'nn') return 'no';
      if (LANGS[code]) return code;
    }
    return 'en';
  }

  // =====================================================================
  // Reading PGN written with other piece letters
  // =====================================================================

  // Letters for K Q R B N. More languages than the app has, for games from elsewhere.
  const PGN_LETTERS = [
    ['Nederlands', 'KDTLP'], ['Deutsch / Norsk / Dansk / Svenska', 'KDTLS'], ['Español / Italiano', 'RDTAC'],
    ['Français', 'RDTFC'], ['Polski', 'KHWGS'], ['Română', 'RDTNC'], ['Português', 'RDTBC'],
    ['Čeština / Slovenčina', 'KDVSJ'], ['Magyar', 'KVBFH'], ['Hrvatski / Srpski', 'KDTLS'],
  ];
  const FIGURES = { '♔': 'K', '♕': 'Q', '♖': 'R', '♗': 'B', '♘': 'N', '♚': 'K', '♛': 'Q', '♜': 'R', '♝': 'B', '♞': 'N', '♙': '', '♟': '' };

  // Split into the [Tag "..."] lines and the moves
  function splitPgn(pgn) {
    const m = /^((?:\s*\[[^\n]*\]\s*(?:\n|$))*)([\s\S]*)$/.exec(pgn);
    return { tags: m[1], moves: m[2] };
  }

  /*
   * Calls load(pgn) with the game as it is and then in every other notation,
   * until one reading contains only legal moves. Returns the name of the
   * language ('' for English letters) or null when no reading works.
   */
  function readPgn(pgn, load) {
    if (load(pgn)) return '';
    const parts = splitPgn(pgn);
    const plain = parts.moves.replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ')
      .replace(/[♔-♟]/g, c => FIGURES[c]).replace(/0-0-0/g, 'O-O-O').replace(/0-0/g, 'O-O');
    if (load(parts.tags + '\n' + plain)) return '';
    for (const [name, letters] of PGN_LETTERS) {
      const back = c => 'KQRBN'[letters.indexOf(c)];
      const set = '[' + letters + ']';
      const moves = plain
        .replace(new RegExp('(^|[\\s.(])(' + set + ')(?=[a-h]?[1-8]?[x:]?[a-h][1-8])', 'g'), (all, before, c) => before + back(c))
        .replace(new RegExp('([a-h][18])=?(' + set + ')(?=[\\s+#!?)]|$)', 'g'), (all, sq, c) => sq + '=' + back(c));
      if (load(parts.tags + '\n' + moves)) return name;
    }
    return null;
  }

  root.I18N = {
    LANGS, t, form, san, detect, readPgn,
    side: c => SIDES[lang][c],
    get lang() { return lang; },
    set lang(l) { if (LANGS[l]) lang = l; },
    setData(d) { data = d; },
    pack: () => data[lang] || null,
  };
})(typeof window !== 'undefined' ? window : globalThis);
