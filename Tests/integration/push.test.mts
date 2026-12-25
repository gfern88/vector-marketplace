import test from 'node:test';
import assert from 'node:assert/strict';
import fastify from 'fastify';
import pg from 'pg';
import { randomUUID, randomBytes } from 'node:crypto';
import { pushTarget, registerPush } from '../../apps/platform/push.ts';
test('alerts accept only HTTPS push endpoints', () => {
  for (const invalid of [
    'https://fcm.googleapis.com.invalid/x',
    'http://web.push.apple.com/',
    'https://localhost/',
    'https://fcm.googleapis.com:8443/x',
    'https://example.org/',
  ])
    assert.equal(pushTarget(invalid), false);
  assert.equal(pushTarget('https://web.push.apple.com/abc'), true);
});
const url = process.env.VECTOR_TEST_DATABASE_URL;
test(
  'a device can receive a test and listing alerts only for its owner, then unsubscribe',
  { skip: !url },
  async () => {
    const admin = new pg.Pool({ connectionString: url }),
      schema = 'push_' + randomBytes(8).toString('hex');
    await admin.query('CREATE SCHEMA ' + schema);
    const pool = new pg.Pool({ connectionString: url, options: '-c search_path=' + schema });
    const app = fastify(),
      id = randomUUID(),
      other = randomUUID();
    const original = process.env.VECTOR_CONNECTION_KEY;
    try {
      process.env.VECTOR_CONNECTION_KEY = randomBytes(32).toString('hex');
      await pool.query('CREATE TABLE users(id uuid PRIMARY KEY)');
      await pool.query('INSERT INTO users VALUES($1),($2)', [id, other]);
      const sender: string[] = [];
      const proxy = {
        query: (sql: string, args: unknown[]) =>
          sql.includes('FROM sessions')
            ? Promise.resolve({ rows: [{ id, role: 'user' }] })
            : pool.query(sql, args),
      } as unknown as pg.Pool;
      const notify = await registerPush(
        app,
        proxy,
        'https://test.invalid',
        async () => true,
        async (_, payload) => {
          sender.push(String(payload));
          return { statusCode: 201, body: '', headers: {} };
        },
      );
      const endpoint = 'https://fcm.googleapis.com/synthetic-only';
      const call = (action: string, who = id) =>
        app.inject({
          method: 'POST',
          url: '/api/v1/alerts',
          headers: { 'x-vector-workspace': who, cookie: 'vector_session=' + 'a'.repeat(43) },
          payload: {
            action,
            endpoint,
            subscription: { endpoint, keys: { auth: 'a'.repeat(22), p256dh: 'b'.repeat(87) } },
          },
        });
      assert.equal((await call('enable', other)).statusCode, 403);
      assert.equal((await call('enable')).statusCode, 200);
      assert.equal((await call('test')).statusCode, 200);
      await notify!(other, { fresh: 1, drops: 0 });
      await notify!(id, { fresh: 1, drops: 1 });
      await call('disable');
      await notify!(id, { fresh: 1, drops: 1 });
      assert.deepEqual(
        sender.map((s) => JSON.parse(s)),
        [{ test: true }, { fresh: 1, drops: 1 }],
      );
    } finally {
      if (original) process.env.VECTOR_CONNECTION_KEY = original;
      else delete process.env.VECTOR_CONNECTION_KEY;
      await app.close();
      await pool.end();
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
      await admin.end();
    }
  },
);
