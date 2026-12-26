/* global __dirname */
// DINFO-FR-007: a draft waiting for signal (yellow) vs a server refusal (red). Run: npm run test:upload-outcome
const ts = require('typescript');
const fs = require('fs');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'lib', 'offline', 'uploadOutcome.ts'), 'utf8');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const m = { exports: {} }; new Function('module', 'exports', 'require', js)(m, m.exports, require);
const { isConnectionFailure } = m.exports;
let pass = 0, fail = 0;
const check = (name, got, want) => { const ok = got === want; ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name); };
const r = (synced, offline, error) => ({ synced, offline, error });
check('uploaded -> not a draft', isConnectionFailure(r(true, false, null)), false);
check('no signal -> draft (yellow)', isConnectionFailure(r(false, true, null)), true);
check('"Network Error" (the tablet in the screenshot) -> draft (yellow)', isConnectionFailure(r(false, false, 'Network Error')), true);
check('timeout -> draft (yellow)', isConnectionFailure(r(false, false, 'timeout of 120000ms exceeded')), true);
check('server refused (HTTP 409) -> red', isConnectionFailure(r(false, false, 'This doctor (PMDC 1-P) is already profiled (HTTP 409)')), false);
check('server error (HTTP 500) -> red', isConnectionFailure(r(false, false, 'Error saving (HTTP 500)')), false);
check('refused and removed from the queue -> red', isConnectionFailure(r(false, false, 'The server refused this profile and it was removed from the queue.')), false);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
