/* global __dirname */
/**
 * DINFO-TC-018: the Doctor Data Capture list must re-check stale phone copies on
 * every successful download, even when the server returns the same list.
 *
 * Uses the real @tanstack/query-core (the library the app uses) and React's
 * useMemo rule (re-run when any dependency changes by Object.is) to replay what
 * happens on the phone: saved list restored on start, a synced copy of a
 * profile that was deleted on the server, then the same list downloaded again.
 *
 * Run: npm run test:stale-profiles
 */
const path = require('path');
const { transform } = require('sucrase');
const fs = require('fs');
const Module = require('module');
const { QueryClient, QueryObserver } = require('@tanstack/query-core');

const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'offline', 'staleProfileCopies.ts'), 'utf8');
const mod = new Module('staleProfileCopies');
mod._compile(transform(src, { transforms: ['typescript', 'imports'] }).code, 'staleProfileCopies.js');
const { staleSyncedCopies } = mod.exports;

let passed = 0;
let failed = 0;
const check = (name, ok) => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
};

/** React's useMemo: recompute only when a dependency changed (Object.is). */
const makeMemo = () => {
  let deps = null;
  let value;
  return (fn, next) => {
    if (!deps || next.length !== deps.length || next.some((d, i) => !Object.is(d, deps[i]))) {
      value = fn();
      deps = next;
    }
    return value;
  };
};

const scenario = async (depsOf) => {
  const qc = new QueryClient();
  const mieId = '020222';
  const key = ['doctor-profiles', 'assigned', mieId];
  const requestedAt = new Map();
  const server = [{ pmdcNumber: '27056-S', filled: false }];
  const local = [{ clientLocalId: 'c1', syncedAt: new Date(Date.now() - 86400000).toISOString(), pmdcNumber: '27056-S' }];

  // App start: the saved list is restored; no download yet this session.
  qc.setQueryData(key, JSON.parse(JSON.stringify(server)), { updatedAt: Date.now() - 600000 });
  const obs = new QueryObserver(qc, {
    queryKey: key,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const at = Date.now();
      const rows = JSON.parse(JSON.stringify(server));
      requestedAt.set(mieId, at);
      return rows;
    },
  });
  const memo = makeMemo();
  const render = (q) => memo(() => staleSyncedCopies(local, q.data, requestedAt.get(mieId)), depsOf(q, local, mieId));

  const first = render(obs.getCurrentResult());
  await new Promise((r) => setTimeout(r, 5));
  const after = render(await obs.refetch());
  qc.clear();
  return { first: first.length, after: after.length };
};

(async () => {
  const before = await scenario((q, local, mie) => [q.data, local, mie]);
  check('old version reproduces the bug: copy kept after the same list is re-downloaded', before.first === 0 && before.after === 0);

  const fixed = await scenario((q, local, mie) => [q.data, q.dataUpdatedAt, local, mie]);
  check('restored list alone never drops a copy', fixed.first === 0);
  check('fixed version drops the copy after the re-download', fixed.after === 1);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
