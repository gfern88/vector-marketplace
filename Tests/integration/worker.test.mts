import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createWorker } from '../../apps/api/worker.ts';

const enqueue = (query: string) => ({ action: 'enqueue', query, permission: 'find_only' });
const status = { action: 'status' };

test('explicitly authorized searches dedupe, check permission and run one at a time', async () => {
  const db = new DatabaseSync(':memory:');
  let permitted = false;
  const calls: string[] = [];
  const entered = Promise.withResolvers<void>();
  const leave = Promise.withResolvers<void>();
  const worker = createWorker(db, async query => {
    calls.push(query);
    if (calls.length === 1) {
      entered.resolve();
      await leave.promise;
    }
    return { state: 'completed', items: [
      { title: 'Chair', url: 'https://www.facebook.com/marketplace/item/1/?tracking=test' },
      { title: 'Other', url: 'https://example.invalid/marketplace/item/2/' },
    ] };
  }, async () => permitted);
  try {
    assert.throws(() => worker.command({ action: 'enqueue', query: 'Chair' }), /permission/);
    worker.command(enqueue('Chair'));
    worker.command(enqueue(' chair '));
    worker.command(enqueue('Desk'));
    worker.command({ ...enqueue('Later'), delayMinutes: 1 });
    await worker.tick();
    assert.deepEqual(calls, []);

    permitted = true;
    const first = worker.tick();
    const overlap = worker.tick();
    await entered.promise;
    assert.equal(overlap, first);
    assert.deepEqual(calls, ['Chair']);
    assert.deepEqual(worker.command(status).jobs.map(job => job.state), ['running', 'queued', 'queued']);
    leave.resolve();
    await first;
    await worker.tick();
    await worker.tick();
    assert.deepEqual(calls, ['Chair', 'Desk']);
    assert.deepEqual(worker.command(status).jobs[0].items, [
      { title: 'Chair', url: 'https://www.facebook.com/marketplace/item/1/' },
    ]);
  } finally {
    leave.resolve();
    await worker.close();
    db.close();
  }
});

test('challenge, manual takeover and cancellation do not release Chrome prematurely', async () => {
  const db = new DatabaseSync(':memory:');
  const entered = Promise.withResolvers<void>();
  const leave = Promise.withResolvers<void>();
  let calls = 0;
  const worker = createWorker(db, async () => {
    calls++;
    if (calls === 1) return { state: 'challenge' };
    entered.resolve();
    await leave.promise;
    return { state: 'completed' };
  }, async () => true);
  try {
    const [job] = worker.command(enqueue('Chair')).jobs;
    await worker.tick();
    assert.equal(worker.command(status).reason, 'challenge');
    await worker.tick();
    assert.equal(calls, 1);

    worker.command({ action: 'resume' });
    const dispatch = worker.tick();
    await entered.promise;
    let released = false;
    const takeover = worker.takeover().then(() => { released = true; });
    assert.equal(worker.command(status).reason, 'manual');
    worker.command({ action: 'cancel', id: job.id });
    await Promise.resolve();
    assert.equal(released, false);
    leave.resolve();
    await Promise.all([dispatch, takeover]);
    assert.equal(worker.command(status).jobs[0].state, 'cancelled');
  } finally {
    leave.resolve();
    await worker.close();
    db.close();
  }
});

test('restart recovers interrupted reads and retains pause; offline searches back off', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'vector-worker-'));
  const filename = join(directory, 'worker.sqlite');
  let db = new DatabaseSync(filename);
  const first = createWorker(db, async () => ({ state: 'completed' }), async () => true);
  try {
    first.command(enqueue('Chair'));
    first.command({ action: 'pause' });
    db.exec("UPDATE search_worker_jobs SET state='running'");
    await first.close();
    db.close();
    db = new DatabaseSync(filename);
    let calls = 0;
    const worker = createWorker(db, async () => {
      calls++;
      return { state: 'offline' };
    }, async () => true);
    assert.equal(worker.command(status).jobs[0].state, 'queued');
    await worker.tick();
    assert.equal(calls, 0);
    worker.command({ action: 'resume' });
    await worker.tick();
    await worker.tick();
    assert.equal(calls, 1);
    const snapshot = worker.command(status);
    assert.equal(snapshot.reason, 'offline');
    assert.equal(snapshot.jobs[0].state, 'queued');
    assert.ok(snapshot.jobs[0].dueAt > Date.now());
    await worker.close();
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a late permission response cannot restart a paused queue, and gateway failure defers work', async () => {
  const db = new DatabaseSync(':memory:');
  const pending = Promise.withResolvers<boolean>();
  const checking = Promise.withResolvers<void>();
  let requests = 0;
  let dispatched = 0;
  const worker = createWorker(db, async () => {
    dispatched++;
    return { state: 'completed' };
  }, async () => {
    if (++requests === 1) throw new Error('Unavailable');
    checking.resolve();
    return pending.promise;
  });
  try {
    for (const delayMinutes of [-1, 0.5, 10081]) {
      assert.throws(() => worker.command({...enqueue('Invalid'), delayMinutes}));
    }
    assert.throws(() => worker.command(enqueue('x'.repeat(121))));
    worker.command(enqueue('Desk'));
    await worker.tick();
    assert.equal(dispatched, 0);
    const dispatch = worker.tick();
    await checking.promise;
    worker.command({action:'pause'});
    pending.resolve(true);
    await dispatch;
    assert.equal(dispatched, 0);
    assert.equal(worker.command(status).jobs[0].state, 'queued');
  } finally {
    pending.resolve(false);
    await worker.close();
    db.close();
  }
});

test('the recent history window always includes older outstanding jobs', async () => {
  const db = new DatabaseSync(':memory:');
  const worker = createWorker(db, async () => ({state:'completed',items:[]}), async () => true);
  try {
    worker.command({...enqueue('Later'), delayMinutes:10});
    for (let i=0;i<55;i++) {
      worker.command(enqueue('Desk '+i));
      await worker.tick();
    }
    const jobs=worker.command(status).jobs;
    assert.equal(jobs.length,51);
    assert.equal(jobs[0].query,'Later');
    assert.equal(jobs[1].query,'Desk 5');
    assert.equal(jobs.at(-1)?.query,'Desk 54');
  } finally {
    await worker.close();
    db.close();
  }
});
