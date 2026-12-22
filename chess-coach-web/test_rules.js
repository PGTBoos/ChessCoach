// One position for every rule the coach recognises: node test_rules.js
// The engine answers are stored in test_rules.json, so this runs in seconds.
const { Pos, buildMoment, ALL_IDS } = (require('./src/coach.js'), require('./src/detectors.js'), globalThis.Coach);
const cases = require('./test_rules.json');
let bad = 0;
for (const c of cases) {
  let pos = new Pos(c.fen);
  if (c.last) pos = pos.push(pos.find(c.last));
  const mv = pos.find(c.move);
  if (!mv) { bad++; console.log('FAIL ' + c.rule + ': ' + c.move + ' is not legal in ' + pos.fen); continue; }
  const m = buildMoment(pos, mv, c.before, c.after);
  if (!m.rules.includes(c.rule)) { bad++; console.log('FAIL ' + c.rule + ' at ' + m.label + ' in ' + pos.fen + ' gives ' + JSON.stringify(m.rules)); }
}
const without = ALL_IDS.filter(id => !cases.some(c => c.rule === id));
console.log((cases.length - bad) + ' / ' + cases.length + ' passed, rules known: ' + ALL_IDS.length + (without.length ? ', without a test: ' + without.join(', ') : ''));
process.exit(bad ? 1 : 0);
