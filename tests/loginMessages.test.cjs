/* global __dirname */
// AUTH-FR-015: a weak connection signs in offline. An answer that is not our
// server's (a mobile network proxy's 403/410) counts as no answer, so it can
// fall back offline; our own 401/403 never does.
const ts = require('typescript');
const fs = require('fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'lib', 'auth', 'loginMessages.ts'), 'utf8');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const m = { exports: {} };
new Function('module', 'exports', 'require', js)(m, m.exports, () => ({}));
const { loginResponseError, LOGIN_MESSAGES } = m.exports;

test('AUTH-FR-015: a proxy refusal (no message of ours) is a weak connection that may go offline', () => {
  for (const status of [403, 410, 407, undefined]) {
    const e = loginResponseError(status, undefined);
    assert.equal(e.message, LOGIN_MESSAGES.WEAK_NETWORK);
    assert.equal(e.isNetworkError, true, `status ${status}`);
  }
});

test('AUTH-FR-015: our own answers never go offline', () => {
  assert.equal(loginResponseError(401, 'Invalid credentials').isNetworkError, undefined);
  assert.equal(loginResponseError(401, 'Invalid credentials').message, LOGIN_MESSAGES.WRONG);
  assert.equal(loginResponseError(403, 'Not a field rep').isNetworkError, undefined);
  assert.equal(loginResponseError(502, undefined).message, LOGIN_MESSAGES.SERVER);
  assert.equal(loginResponseError(502, undefined).isNetworkError, undefined);
});

test('AUTH-FR-015: the first-sign-in message names the weak connection and the internet it needs', () => {
  assert.match(LOGIN_MESSAGES.WEAK_FIRST_SIGN_IN, /weak or unstable/);
  assert.match(LOGIN_MESSAGES.WEAK_FIRST_SIGN_IN, /first time on this tablet needs internet/);
});
