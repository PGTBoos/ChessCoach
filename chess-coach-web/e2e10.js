// The app in all five languages, on a phone-sized screen: starts in the phone's language, plays, coaches,
// imports PGN in Dutch notation, exports English PGN, switches language, and leaves no English text behind.
const { chromium } = require('playwright');
const fs = require('fs');
const html = fs.readFileSync(__dirname + '/android/assets/index.html', 'utf8');
const langs = JSON.parse(fs.readFileSync(__dirname + '/src/langs.json', 'utf8'));
const DUTCH = '[White "Jan"]\n[Black "Piet"]\n[Result "1-0"]\n\n1. e4 e5 2. Pf3 d6 3. Lc4 Lg4 4. Pc3 g6 5. Pxe5 Lxd1 6. Lxf7+ Ke7 7. Pd5# 1-0';
const LOCALES = { en: 'en-GB', nl: 'nl-NL', de: 'de-DE', no: 'nb-NO', es: 'es-ES' };
const KNIGHT = { en: 'N', nl: 'P', de: 'S', no: 'S', es: 'C' };
let bad = 0;
const check = (what, ok, extra) => { if (!ok) bad++; console.log((ok ? '  ok   ' : '  FAIL ') + what + (extra ? ': ' + extra : '')); };
(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  for (const [lang, locale] of Object.entries(LOCALES)) {
    console.log(lang);
    const ctx = await b.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, locale });
    await ctx.addInitScript(() => { window.saved = []; window.ChessApp = { saveFile: (n, t) => window.saved.push([n, t]) }; });
    await ctx.route('https://appassets.androidplatform.net/**', r => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
    await ctx.route('https://api.chess.com/**', r => r.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: '{}' }));
    const p = await ctx.newPage(), errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.goto('https://appassets.androidplatform.net/index.html');
    await p.waitForSelector('[data-sq="e2"]');
    const ui = lang === 'en' ? {} : langs[lang].ui;
    const T = k => ui[k] || k;
    // Texts on screen that are still the English key while the translation is different
    const leftovers = async where => {
      const left = await p.evaluate(ui => {
        const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (w.nextNode()) {
          const n = w.currentNode, s = n.nodeValue.trim(), tag = n.parentElement.tagName;
          if (tag !== 'SCRIPT' && tag !== 'STYLE' && ui[s] && ui[s] !== s) out.push(s);
        }
        for (const e of document.querySelectorAll('[placeholder],[aria-label],[title]')) for (const a of ['placeholder', 'aria-label', 'title']) {
          const s = (e.getAttribute(a) || '').trim(); if (ui[s] && ui[s] !== s) out.push(a + ': ' + s);
        }
        return out;
      }, ui);
      // a word that is also a word in this language (Start, Variant) is fine
      const values = new Set(Object.values(ui));
      const real = left.filter(s => !values.has(s));
      check('no English left, ' + where, !real.length, real.slice(0, 5).join(' | '));
      const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      check('fits the width, ' + where, over <= 0, over > 0 ? over + ' px too wide' : '');
    };
    check('starts in ' + lang, await p.inputValue('#lang') === lang);
    const n = k => p.waitForFunction(k => document.querySelectorAll('#moves span[data-i]').length >= k, k, { timeout: 40000 });
    await p.tap('[data-sq="g1"]'); await p.tap('[data-sq="f3"]'); await n(2);
    await p.waitForTimeout(9000);
    const moves = (await p.innerText('#moves')).replace(/\s+/g, ' ');
    check('piece letter on screen', moves.includes(KNIGHT[lang] + 'f3'), moves);
    console.log('       coach: ' + (await p.innerText('#coach')).replace(/\s+/g, ' ').slice(0, 330));
    await leftovers('play');
    await p.click('#b-pgn');
    await p.click('#pgn-save');
    const pgn = await p.evaluate(() => window.saved[0][1]);
    check('PGN export stays English', /1\. Nf3/.test(pgn));
    await leftovers('PGN'); await p.evaluate(() => document.querySelector('#pgn-dialog').close());
    await p.click('#tab-train'); await leftovers('train');
    await p.click('#tab-report');
    check('help opens on first visit', await p.evaluate(() => document.querySelector('#help-dialog').open));
    await leftovers('help');
    await p.evaluate(() => document.querySelector('#help-dialog').close());
    await p.fill('#rep-player', 'nobody'); await p.click('#imp-go');
    const unknown = T('chess.com does not know the username "{user}".').replace('{user}', 'nobody');
    await p.waitForFunction(s => document.querySelector('#imp-msg').textContent.includes(s), unknown, { timeout: 15000 }).then(() => check('chess.com message', true), async () => check('chess.com message', false, await p.textContent('#imp-msg')));
    await p.fill('#rep-player', 'Piet');
    await p.fill('#rep-pgn', DUTCH); await p.selectOption('#rep-depth', { index: 0 }).catch(() => {});
    await p.click('#rep-go');
    const done = T('Done. Games: {n}, new puzzles from your mistakes: {puzzles}.').split('{n}')[0];
    await p.waitForFunction(s => document.body.innerText.includes(s), done, { timeout: 120000 });
    const all = await p.innerText('body');
    check('Dutch notation recognised', all.includes('Nederlands') && all.includes(T('The moves were written in another language ({name}); I converted them.').split('(')[0].trim()));
    await leftovers('report');
    await p.click('#tab-rules'); await leftovers('rules');
    const other = lang === 'es' ? 'nl' : 'es';
    await p.selectOption('#lang', other); await p.waitForTimeout(300);
    check('switches to ' + other, (await p.innerText('body')).includes(langs[other].ui['Rules & openings'] || langs[other].ui['Rules and openings']));
    await p.reload(); await p.waitForSelector('[data-sq="e2"]', { state: 'attached' });
    check('choice remembered', await p.inputValue('#lang') === other);
    check('no script errors', !errors.length, errors.join(' | '));
    await ctx.close();
  }
  await b.close();
  console.log(bad ? bad + ' FAILED' : 'all passed'); process.exit(bad ? 1 : 0);
})().catch(e => { console.error('TEST STOPPED', e.message); process.exit(1); });
