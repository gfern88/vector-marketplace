import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAttemptLedger } from '../../packages/domain/attempts.ts';

const evidence = { kind: 'observed_reply', reference: 'synthetic-observation-1' } as const;

test('two connections cannot claim one operation concurrently; expired claims are fenced', t => {
  const directory = mkdtempSync(join(tmpdir(), 'vector-attempts-'));
  const filename = join(directory, 'vector.sqlite');
  const one = new DatabaseSync(filename);
  const two = new DatabaseSync(filename);
  t.after(() => {
    one.close();
    two.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const firstWorker = createAttemptLedger(one);
  const secondWorker = createAttemptLedger(two);
  const original = firstWorker.claim('reply:one', 100, 1_000);
  assert.ok(original);
  assert.equal(secondWorker.claim('reply:one', 100, 1_001), null);
  assert.equal(firstWorker.markDispatched(original, 1_100), false);
  const replacement = secondWorker.claim('reply:one', 100, 1_100);
  assert.ok(replacement);
  assert.notEqual(replacement.fence, original.fence);
  assert.equal(firstWorker.markDispatched(original, 1_101), false);
  assert.equal(secondWorker.markDispatched(replacement, 1_101), true);
  assert.equal(secondWorker.markDispatched(replacement, 1_102), false);
  assert.equal(firstWorker.markNeedsReview(original, 1_102), false);
  assert.equal(firstWorker.claim('reply:one', 100, 1_300), null);
});

test('a lost acknowledgement becomes review after restart and is settled with evidence once', t => {
  const directory = mkdtempSync(join(tmpdir(), 'vector-attempts-'));
  const filename = join(directory, 'vector.sqlite');

  const first = new DatabaseSync(filename);
  const attempt = (() => {
    try {
      first.exec('CREATE TABLE accounting (sent INTEGER NOT NULL); INSERT INTO accounting VALUES (0)');
      const ledger = createAttemptLedger(first);
      const attempt = ledger.claim('reply:lost-ack', 100, 2_000);
      assert.ok(attempt);
      assert.equal(ledger.markDispatched(attempt, 2_001), true);
      return attempt;
    } finally {
      first.close();
    }
  })();

  const resumed = new DatabaseSync(filename);
  t.after(() => {
    resumed.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const restarted = createAttemptLedger(resumed);
  assert.deepEqual(restarted.recoverExpired(2_099), []);
  assert.deepEqual(restarted.recoverExpired(2_100), ['reply:lost-ack']);
  assert.deepEqual(restarted.recoverExpired(2_101), []);
  assert.equal(restarted.get(attempt.operationKey)?.state, 'needs_you');
  assert.equal(restarted.get(attempt.operationKey)?.accountedAt, null);
  assert.equal(restarted.claim(attempt.operationKey, 100, 2_102), null);

  const readSent = () => resumed.prepare('SELECT sent FROM accounting').get()?.sent;
  const applyAccounting = (database: DatabaseSync): undefined => {
    database.exec('UPDATE accounting SET sent = sent + 1');
  };
  assert.equal(readSent(), 0);
  assert.throws(() => restarted.settleFromEvidence(attempt, { ...evidence, reference: '' }, applyAccounting, 2_103),
    /evidence is required/);
  assert.equal(restarted.settleFromEvidence({ ...attempt, fence: 'wrong-fence' }, evidence, applyAccounting, 2_103), false);
  assert.equal(readSent(), 0);
  assert.throws(() => restarted.settleFromEvidence(attempt, evidence, database => {
    applyAccounting(database);
    throw new Error('Interrupted accounting');
  }, 2_104), /Interrupted accounting/);
  assert.equal(readSent(), 0);
  assert.equal(restarted.get(attempt.operationKey)?.state, 'needs_you');

  assert.equal(restarted.settleFromEvidence(attempt, evidence, applyAccounting, 2_105), true);
  assert.equal(restarted.settleFromEvidence(attempt, evidence, applyAccounting, 2_106), false);
  assert.equal(readSent(), 1);
  const record = restarted.get(attempt.operationKey);
  assert.equal(record?.state, 'settled');
  assert.equal(record.accountedAt, 2_105);
  assert.equal(record.evidenceReference, evidence.reference);
  assert.equal(restarted.claim(attempt.operationKey, 100, 2_500), null);
});

test('evidence cannot settle an undispatched claim and a known disconnect can flag review immediately', () => {
  const database = new DatabaseSync(':memory:');
  try {
    const ledger = createAttemptLedger(database);
    const attempt = ledger.claim('reply:disconnected', 100, 3_000);
    assert.ok(attempt);
    const unexpectedAccounting = () => { assert.fail('Undispatched accounting'); };
    assert.equal(ledger.settleFromEvidence(attempt, evidence, unexpectedAccounting, 3_001), false);
    assert.equal(ledger.markDispatched(attempt, 3_002), true);
    assert.equal(ledger.markNeedsReview(attempt, 3_003), true);
    assert.equal(ledger.get(attempt.operationKey)?.state, 'needs_you');
  } finally {
    database.close();
  }
});
