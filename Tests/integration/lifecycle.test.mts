import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import pg from 'pg';
import { openDatabase } from '../../apps/platform/db.ts';
import { lifecycle } from '../../apps/platform/lifecycle.ts';
import type { Provisioner } from '../../apps/platform/lifecycle.ts';

const testDatabase = process.env.VECTOR_TEST_DATABASE_URL;

async function fixture(t: TestContext) {
  const control = new pg.Pool({ connectionString: testDatabase });
  const schema = 'lifecycle_test_' + randomUUID().replaceAll('-', '');
  await control.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(testDatabase!);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const previousDatabase = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url.toString();
  let pool: pg.Pool | undefined;
  let manager: Awaited<ReturnType<typeof lifecycle>> | undefined;
  try {
    pool = await openDatabase();
  } finally {
    if (previousDatabase === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabase;
    t.after(async () => {
      await manager?.close();
      await pool?.end();
      await control.query(`DROP SCHEMA ${schema} CASCADE`);
      await control.end();
    });
  }
  const database = pool;
  const administrator = randomUUID();
  const member = randomUUID();
  await database.query(`
    INSERT INTO users(id,email,password_hash,role,status) VALUES
      ($1,'administrator@example.invalid','synthetic-password-hash','admin','active'),
      ($2,'member@example.invalid','synthetic-password-hash','user','active')
  `, [administrator, member]);

  return {
    administrator,
    member,
    database,
    async run(perform: Provisioner, disconnect: (id: string) => void = () => {}) {
      manager = await lifecycle(database, perform, disconnect);
      return manager;
    },
    async workspace() {
      const { rows } = await database.query(`
        SELECT u.status,w.state,w.enabled,w.revision FROM users u
        JOIN workspaces w ON w.user_id=u.id WHERE u.id=$1
      `, [member]);
      return rows[0];
    },
    async auditedActions() {
      const { rows } = await database.query('SELECT action FROM workspace_audit WHERE target=$1 ORDER BY id', [member]);
      return rows.map(row => row.action);
    },
  };
}

async function eventually(assertion: () => Promise<void>) {
  const limit = Date.now() + 4000;
  while (true) {
    try {
      return await assertion();
    } catch (error) {
      if (Date.now() >= limit) throw error;
      await setTimeout(15);
    }
  }
}

test('suspending while provisioning is blocked overrides start and revokes the session atomically', { skip: !testDatabase }, async t => {
  const f = await fixture(t);
  const startFinished = Promise.withResolvers<void>();
  const calls: Array<Parameters<Provisioner>[1]> = [];
  const disconnects: string[] = [];
  let actual: Awaited<ReturnType<Provisioner>> = 'absent';
  const manager = await f.run(async (id, action) => {
    assert.equal(id, f.member);
    calls.push(action);
    if (action === 'start') {
      await startFinished.promise;
      actual = 'running';
    }
    if (action === 'stop') actual = 'stopped';
    return actual;
  }, id => disconnects.push(id));

  try {
    await eventually(async () => assert.deepEqual(calls, ['start']));
    await f.database.query(`
      INSERT INTO sessions(token_hash,user_id,expires_at) VALUES ('synthetic-session',$1,now() + interval '1 hour')
    `, [f.member]);
    assert.equal(await manager.change(f.administrator, f.member, 'suspend'), true);
    assert.deepEqual(calls, ['start']);
    assert.deepEqual(disconnects, [f.member]);
    assert.equal((await f.workspace()).status, 'suspended');
    assert.equal((await f.database.query('SELECT 1 FROM sessions WHERE user_id=$1', [f.member])).rowCount, 0);
    assert.deepEqual(await f.auditedActions(), ['suspend']);
  } finally {
    startFinished.resolve();
  }

  await eventually(async () => {
    const workspace = await f.workspace();
    assert.equal(workspace.status, 'suspended');
    assert.equal(workspace.enabled, false);
    assert.equal(workspace.state, 'stopped');
    assert.ok(calls.includes('stop'));
    assert.equal(actual, 'stopped');
  });
  assert.equal(await manager.state(f.member), 'stopped');
  assert.equal(await manager.change(f.administrator, f.member, 'start'), false);
});

test('only valid stop, start, resume and archive transitions are audited', { skip: !testDatabase }, async t => {
  const f = await fixture(t);
  const calls: Array<Parameters<Provisioner>[1]> = [];
  const manager = await f.run(async (id, action) => {
    assert.equal(id, f.member);
    calls.push(action);
    if (action === 'start') return 'running';
    if (action === 'archive') return 'absent';
    return 'stopped';
  });
  const waitFor = (state: string) => eventually(async () => assert.equal((await f.workspace()).state, state));

  await waitFor('running');
  assert.equal(await manager.change(f.administrator, f.member, 'resume'), false);
  assert.equal(await manager.change(f.administrator, f.member, 'retry'), false);
  assert.equal(await manager.change(f.member, f.member, 'stop'), false);
  assert.equal(await manager.change(f.administrator, f.administrator, 'stop'), false);
  assert.equal(await manager.change(f.administrator, f.member, 'stop'), true);
  await waitFor('stopped');
  assert.equal((await f.workspace()).status, 'active');
  assert.equal((await f.workspace()).enabled, false);
  assert.equal(await manager.change(f.administrator, f.member, 'retry'), false);
  assert.equal(await manager.change(f.administrator, f.member, 'start'), true);
  await waitFor('running');

  assert.equal(await manager.change(f.administrator, f.member, 'suspend'), true);
  await waitFor('stopped');
  assert.equal(await manager.change(f.administrator, f.member, 'resume'), true);
  await waitFor('running');
  assert.equal((await f.workspace()).status, 'active');
  assert.equal(await manager.change(f.administrator, f.member, 'archive'), true);
  await waitFor('stopped');
  assert.equal((await f.workspace()).status, 'archived');
  assert.ok(calls.includes('archive'));
  assert.equal(await manager.change(f.administrator, f.member, 'resume'), false);
  assert.deepEqual(await f.auditedActions(), ['stop', 'start', 'suspend', 'resume', 'archive']);
});

test('one of two concurrent retry requests can recover an enabled failed workspace', { skip: !testDatabase }, async t => {
  const f = await fixture(t);
  let startsSucceed = false;
  const manager = await f.run(async (_id, action) => action === 'start' ? (startsSucceed ? 'running' : 'failed') : 'stopped');
  await eventually(async () => assert.equal((await f.workspace()).state, 'failed'));
  startsSucceed = true;
  const results = await Promise.all([
    manager.change(f.member, f.member, 'retry'),
    manager.change(f.administrator, f.member, 'retry'),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  await eventually(async () => assert.equal((await f.workspace()).state, 'running'));
  assert.deepEqual(await f.auditedActions(), ['retry']);
});
