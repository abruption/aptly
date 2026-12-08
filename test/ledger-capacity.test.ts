import assert from 'node:assert/strict';
import { readFileSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Router } from '../src/core.ts';
import { acquireLedgerLock } from '../src/ledger-lock.ts';
import { ledgerPolicy, ledgerRequest } from '../test-support/ledger-child.ts';
import { createTestTemp } from '../test-support/temp.ts';
import { protectNewWindowsPrivateDirectory } from '../src/windows-private.ts';

const limit = 16 * 1024 * 1024;

function fixture(t: TestContext) {
  const directory = createTestTemp(t, 'codex-ledger-capacity-');
  if (process.platform === 'win32') protectNewWindowsPrivateDirectory(directory);
  const ledgerPath = join(directory, 'ledger.json');
  let calls = 0;
  const router = new Router({ ledgerPath, policy: ledgerPolicy(), provider: async () => {
    calls++;
    return { choice: 'codex-routine' };
  } });
  return { ledgerPath, router, calls: () => calls };
}

test('the exact read limit preserves cache; an oversized ledger stays untouched', async t => {
  const { ledgerPath, router, calls } = fixture(t);
  const input = ledgerRequest('retained');
  assert.equal((await router.recommend(input)).status, 'recommended');
  const compact = readFileSync(ledgerPath);
  writeFileSync(ledgerPath, Buffer.concat([compact, Buffer.alloc(limit - compact.length, ' ')]));
  assert.equal((await router.recommend(input)).cached, true);
  assert.equal(router.budgetStatus().usage.total_calls, 1);
  truncateSync(ledgerPath, limit + 1);
  assert.equal((await router.recommend(input)).reason, 'ledger_too_large');
  assert.throws(() => router.budgetStatus(), { code: 'ledger_too_large' });
  assert.equal(statSync(ledgerPath).size, limit + 1);
  assert.equal(calls(), 1);
});

test('near-limit ledger retains unknown IDs and declines a paid request lacking completion space', async t => {
  const { ledgerPath, router, calls } = fixture(t);
  const cached = ledgerRequest('retained');
  assert.equal((await router.recommend(cached)).status, 'recommended');
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  const retained = ledger.requests.retained;
  const filler = JSON.stringify({ digest: 'a'.repeat(64), state: 'unknown' });
  const base = JSON.stringify(ledger);
  const prefix = base.slice(0, -2);
  const makeEntry = (id: string) => `,"${id}":${filler}`;
  const maxPrefix = limit - 115;
  const entries: string[] = [];
  let bytes = Buffer.byteLength(prefix) + 2;
  for (let index = 0; ; index++) {
    const entry = makeEntry(`f-${String(index).padStart(7, '0')}`);
    if (bytes + entry.length > maxPrefix) break;
    entries.push(entry);
    bytes += entry.length;
  }
  const original = prefix + entries.join('') + '}}';
  writeFileSync(ledgerPath, original);
  assert.equal((await router.recommend(cached)).cached, true);
  assert.equal((await router.recommend(ledgerRequest('f-0000000'))).reason, 'request_conflict');
  assert.equal((await router.recommend(ledgerRequest('paid'))).reason, 'ledger_full');
  assert.equal((await router.recommend({ ...ledgerRequest('unpaid'), task: {
    ...ledgerRequest('unpaid').task, context_sufficient: false,
  } })).reason, 'ledger_full');
  assert.equal(calls(), 1);
  assert.equal(router.budgetStatus().usage.total_calls, 1);
  assert.equal(readFileSync(ledgerPath, 'utf8'), original);
  assert.deepEqual(router.state.requests.retained, retained);
});

test('an unrepresentable legacy budget counter cannot dispatch or overwrite the ledger', async t => {
  const { ledgerPath, router, calls } = fixture(t);
  acquireLedgerLock(ledgerPath).release();
  const original = JSON.stringify({ version: 1, calls: 1e9, estimated_usd: 0, days: { '2000-01-01': 1e9 }, requests: {} });
  writeFileSync(ledgerPath, original, { mode: 0o600 });
  router.policy.max_total_calls = 0;
  assert.equal((await router.recommend(ledgerRequest('overflow'))).reason, 'ledger_error');
  assert.equal(readFileSync(ledgerPath, 'utf8'), original);
  assert.equal(calls(), 0);
});

test('a legacy cost that cannot grow by one reservation fails closed', async t => {
  const { ledgerPath, router, calls } = fixture(t);
  acquireLedgerLock(ledgerPath).release();
  const original = JSON.stringify({ version: 1, calls: 1, estimated_usd: 1e300, days: { '2000-01-01': 1 }, requests: {} });
  writeFileSync(ledgerPath, original, { mode: 0o600 });
  router.policy.max_estimated_usd = 0;
  assert.equal((await router.recommend(ledgerRequest('lost-cost'))).reason, 'ledger_error');
  assert.equal(readFileSync(ledgerPath, 'utf8'), original);
  assert.equal(calls(), 0);
});

test('a rejected completion retains the persisted unknown record and usage', async t => {
  const { ledgerPath, router, calls } = fixture(t);
  const save = router.save.bind(router);
  router.save = reservedBytes => {
    if (calls() > 0) throw Object.assign(new Error('synthetic capacity failure'), { code: 'ledger_full' });
    save(reservedBytes);
  };
  const request = ledgerRequest('unknown');
  assert.equal((await router.recommend(request)).reason, 'ledger_full');
  assert.equal(router.state.requests.unknown.state, 'unknown');
  assert.equal(JSON.parse(readFileSync(ledgerPath, 'utf8')).requests.unknown.state, 'unknown');
  assert.equal((await router.recommend(request)).reason, 'outcome_unknown');
  assert.equal(router.budgetStatus().usage.total_calls, 1);
  assert.equal(calls(), 1);
});
