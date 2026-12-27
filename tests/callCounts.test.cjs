/* global __dirname */
// TEL-FR-008: the phone counts calls the way the server does — a repeat call to
// the same doctor within 5 minutes is the same visit, not a second call.
const ts = require('typescript');
const fs = require('fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'lib', 'usage', 'callCounts.ts'), 'utf8');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const m = { exports: {} };
new Function('module', 'exports', 'require', js)(m, m.exports, () => ({}));
const { countVisits } = m.exports;
const at = (hhmmss) => Date.parse(`2026-12-26T${hhmmss}+05:00`);
const call = (doctor, start, secs, unsent = false) => ({ doctor, start: at(start), end: at(start) + secs * 1000, unsent });

test('TEL-FR-008: Rimsha Javaid 26 Dec — 7 calls, one a repeat within 5 minutes, count 6', () => {
  const calls = [
    call('795817', '13:04:26', 35), call('275369', '13:05:07', 10), call('426496', '13:06:02', 13),
    call('787847', '13:06:38', 15), call('765474', '13:07:24', 8), call('795817', '13:08:17', 16),
    call('513037', '13:09:11', 5),
  ];
  assert.deepEqual(countVisits(calls), { made: 6, unsent: 0 });
});

test('TEL-FR-008: the same doctor later than 5 minutes is a new call', () => {
  assert.equal(countVisits([call('1', '10:00:00', 60), call('1', '10:07:00', 60)]).made, 2);
});

test('TEL-FR-008: unsent counts visits whose first call is not on the server yet', () => {
  const r = countVisits([call('1', '10:00:00', 60, true), call('1', '10:02:00', 30, true), call('2', '11:00:00', 30, false)]);
  assert.deepEqual(r, { made: 2, unsent: 1 });
});
