/* global __dirname */
// DINFO-DATA-006 / DINFO-TC-017: when a synced phone copy of a doctor profile is dropped. Run: npm run test:stale-profiles
const ts = require('typescript');
const fs = require('fs');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'lib', 'offline', 'staleProfileCopies.ts'), 'utf8');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const m = { exports: {} }; new Function('module', 'exports', js)(m, m.exports);
const { staleSyncedCopies } = m.exports;
const T = Date.parse('2026-12-15T10:00:00Z');
const copy = (id, pmdc, synced) => ({ clientLocalId: id, pmdcNumber: pmdc, syncedAt: synced });
const iso = (ms) => new Date(ms).toISOString();
let pass = 0, fail = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got.map(c => c.clientLocalId)) === JSON.stringify(want); ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : `  got ${JSON.stringify(got.map(c => c.clientLocalId))} want ${JSON.stringify(want)}`)); };
const server = (rows) => rows.map(([p, f]) => ({ pmdcNumber: p, filled: f }));
// DROP cases
check('deleted on server: list requested after sync, not filled -> drop', staleSyncedCopies([copy('a', '27056-S', iso(T))], server([['27056-S', false]]), T + 60000), ['a']);
check('PMDC spacing/case differs -> still matched and dropped', staleSyncedCopies([copy('a', ' 27056-s ', iso(T))], server([['27056-S', false]]), T + 1), ['a']);
check('only the deleted one dropped, others kept', staleSyncedCopies([copy('a', '1-P', iso(T)), copy('b', '2-P', iso(T))], server([['1-P', false], ['2-P', true]]), T + 1000), ['a']);
// KEEP cases
check('waiting to sync (syncedAt null) -> never dropped', staleSyncedCopies([copy('a', '1-P', null)], server([['1-P', false]]), T + 1000), []);
check('server says filled -> kept', staleSyncedCopies([copy('a', '1-P', iso(T))], server([['1-P', true]]), T + 1000), []);
check('RACE: list requested BEFORE the copy synced -> kept', staleSyncedCopies([copy('a', '1-P', iso(T))], server([['1-P', false]]), T - 1), []);
check('list requested at the same ms as sync -> kept', staleSyncedCopies([copy('a', '1-P', iso(T))], server([['1-P', false]]), T), []);
check('list from saved cache after restart (no request time) -> kept', staleSyncedCopies([copy('a', '1-P', iso(T))], server([['1-P', false]]), undefined), []);
check('no server list yet (offline) -> kept', staleSyncedCopies([copy('a', '1-P', iso(T))], undefined, T + 1000), []);
check('doctor not in the server list (unassigned) -> kept', staleSyncedCopies([copy('a', '9-P', iso(T))], server([['1-P', false]]), T + 1000), []);
check('broken syncedAt -> kept', staleSyncedCopies([copy('a', '1-P', 'not-a-date')], server([['1-P', false]]), T + 1000), []);
check('empty PMDC on copy -> kept', staleSyncedCopies([copy('a', '', iso(T))], server([['', false]]), T + 1000), []);
check('doctor listed twice, one row filled -> kept', staleSyncedCopies([copy('a', '1-P', iso(T))], server([['1-P', false], ['1-P', true]]), T + 1000), []);
check('empty server list -> kept', staleSyncedCopies([copy('a', '1-P', iso(T))], [], T + 1000), []);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
