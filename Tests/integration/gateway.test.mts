import test from 'node:test';
import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import { gateway } from '../../apps/platform/server.ts';

test('gateway enforces account CSP and authenticates imports before and after parsing', async (t) => {
  let member = true;
  let reads = 0;
  const pool = {
    async query(sql: string) {
      if (sql.includes('FROM sessions')) {
        reads++;
        return { rows: member ? [{ id: 'member', role: 'user' }] : [] };
      }
      if (sql.startsWith('SELECT state,enabled')) return { rows: [{ state: 'running', enabled: true }] };
      return { rows: [] };
    },
  } as unknown as Pool;
  const app = await gateway(pool, async () => {
    throw Error('Unexpected provisioning');
  });
  t.after(() => app.close());
  app.addHook('preValidation', async (req) => {
    if (req.method === 'POST') member = false;
  });
  const host = '127.0.0.1:3100';
  for (const url of [
    '/account/',
    '/account/integrations.html',
    '/account/google.html',
    '/account/microsoft.html',
  ]) {
    const page = await app.inject({ url, headers: { host } });
    assert.equal(page.statusCode, 200);
    assert.match(String(page.headers['content-security-policy']), /script-src 'self'/);
    assert.doesNotMatch(page.body, /<script(?![^>]*src=)|\sonclick=/i);
    assert.equal(page.headers['cross-origin-resource-policy'], 'same-origin');
  }
  const send = (workspace: string, cookie = '', payload = '{') =>
    app.inject({
      method: 'POST',
      url: '/api/v1/bridge',
      payload,
      headers: {
        host,
        origin: 'http://' + host,
        cookie,
        'content-type': 'application/json',
        'x-vector-workspace': workspace,
      },
    });
  const session = 'vector_session=' + 'a'.repeat(43);
  assert.equal((await send('member')).statusCode, 401);
  assert.equal((await send('stale', session)).statusCode, 403);
  assert.equal((await send('member', session)).statusCode, 400);
  reads = 0;
  assert.equal((await send('member', session, '{}')).statusCode, 401);
  assert.equal(reads, 2);
});
