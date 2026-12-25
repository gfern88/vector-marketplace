import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import nodeTest, { type TestContext } from 'node:test';
import pg from 'pg';
import { calendars } from '../../apps/platform/calendars.ts';

const database = process.env.VECTOR_TEST_DATABASE_URL;
const test = database ? nodeTest : nodeTest.skip;
const user = { id: '00000000-0000-4000-8000-000000000101', role: 'user' };
const originalFetch = globalThis.fetch;

async function fixture(t: TestContext) {
  assert.ok(database, 'VECTOR_TEST_DATABASE_URL is required');
  const admin = new pg.Pool({ connectionString: database });
  const schema = 'cal_test_' + randomUUID().replaceAll('-', '');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(database);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const pool = new pg.Pool({ connectionString: url.toString() });
  await pool.query(`CREATE TABLE users(id uuid PRIMARY KEY)`);
  await pool.query('INSERT INTO users(id) VALUES($1)', [user.id]);
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  process.env.GOOGLE_CLIENT_ID = 'fixture-google';
  process.env.GOOGLE_CLIENT_SECRET = 'fixture-secret';
  process.env.MICROSOFT_CLIENT_ID = 'fixture-microsoft';
  process.env.MICROSOFT_CLIENT_SECRET = 'fixture-secret';
  process.env.MICROSOFT_TENANT_ID = 'common';
  const seal = (scope: string, plain: string) => `${scope}|${Buffer.from(plain).toString('base64')}`;
  const open = (scope: string, cipher: string) => {
    assert.ok(cipher.startsWith(`${scope}|`), 'provider and user scope must be used for encryption');
    return Buffer.from(cipher.slice(scope.length + 1), 'base64').toString();
  };
  return { pool, run: calendars(pool as any, seal, open, 'https://fixture.invalid') };
}

function response(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

test('OAuth state is one use, PKCE is sent, pending connection is not connected', async (t) => {
  const { pool, run } = await fixture(t);
  const connect = (await run(user, { action: 'connect', provider: 'google' })) as any;
  const auth = new URL(connect.authorizationUrl);
  assert.equal(auth.searchParams.get('redirect_uri'), 'https://fixture.invalid/account/google.html');
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  const pending = (await run(user, { action: 'status' })) as any;
  assert.equal(pending.providers.find((x: any) => x.provider === 'google').connected, false);
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://oauth2.googleapis.com/token');
    assert.match(String(init?.body), /code_verifier=/);
    return response({
      access_token: 'synthetic-access',
      refresh_token: 'synthetic-refresh',
      expires_in: 3600,
    });
  };
  assert.deepEqual(
    await run(user, { action: 'callback', provider: 'google', code: 'code', state: connect.state }),
    { provider: 'google', connected: true },
  );
  await assert.rejects(
    run(user, { action: 'callback', provider: 'google', code: 'code', state: connect.state }),
  );
  const connected = (await run(user, { action: 'status' })) as any;
  assert.equal(connected.providers.find((x: any) => x.provider === 'google').connected, true);
  const stored = await pool.query('SELECT tokens FROM calendar_connections WHERE user_id=$1', [user.id]);
  assert.doesNotMatch(stored.rows[0].tokens, /synthetic-access/);
});

test('Microsoft availability requests calendarView with travel buffers and no event details', async (t) => {
  const { run } = await fixture(t);
  const c = (await run(user, { action: 'connect', provider: 'microsoft' })) as any;
  globalThis.fetch = async (url, init) =>
    String(url).includes('oauth2/v2.0/token')
      ? response({ access_token: 'ms-token', refresh_token: 'ms-refresh', expires_in: 3600 })
      : response({ value: [{ showAs: 'free', isCancelled: false }] });
  await run(user, { action: 'callback', provider: 'microsoft', code: 'code', state: c.state });
  globalThis.fetch = async (url, init) => {
    assert.equal(new URL(String(url)).origin, 'https://graph.microsoft.com');
    assert.equal(new URL(String(url)).pathname, '/v1.0/me/calendarView');
    assert.deepEqual(new URL(String(url)).searchParams.get('$select'), 'showAs,isCancelled');
    const h = new Headers(init?.headers);
    assert.equal(h.get('authorization'), 'Bearer ms-token');
    const u = new URL(String(url));
    assert.equal(u.searchParams.get('startDateTime'), '2026-06-01T09:45:00.000Z');
    assert.equal(u.searchParams.get('endDateTime'), '2026-06-01T11:20:00.000Z');
    return response({ value: [{ showAs: 'free', isCancelled: false }] });
  };
  assert.deepEqual(
    await run(user, {
      action: 'availability',
      start: '2026-06-01T10:00:00Z',
      end: '2026-06-01T11:00:00Z',
      travelBeforeMinutes: 15,
      travelAfterMinutes: 20,
    }),
    { available: true, providers: [{ provider: 'microsoft', available: true }] },
  );
});

test('Google permission errors and missing provider data fail closed', async (t) => {
  const { run } = await fixture(t);
  const c = (await run(user, { action: 'connect', provider: 'google' })) as any;
  globalThis.fetch = async () => response({ access_token: 'g-token', expires_in: 3600 });
  await run(user, { action: 'callback', provider: 'google', code: 'code', state: c.state });
  globalThis.fetch = async () =>
    response({ calendars: { primary: { errors: [{ reason: 'forbidden' }], busy: [] } } });
  await assert.rejects(
    run(user, { action: 'availability', start: '2026-06-01T10:00:00Z', end: '2026-06-01T11:00:00Z' }),
  );
});

test('a busy event overlapping the travel-buffered proposal is unavailable', async (t) => {
  const { run } = await fixture(t);
  const c = (await run(user, { action: 'connect', provider: 'microsoft' })) as any;
  globalThis.fetch = async (url) =>
    String(url).includes('oauth2/v2.0/token')
      ? response({ access_token: 'ms-token', expires_in: 3600 })
      : response({
          value: [
            {
              showAs: 'busy',
              isCancelled: false,
              start: { dateTime: '2026-06-01T09:50:00Z' },
              end: { dateTime: '2026-06-01T10:00:00Z' },
            },
          ],
        });
  await run(user, { action: 'callback', provider: 'microsoft', code: 'code', state: c.state });
  const result = (await run(user, {
    action: 'availability',
    start: '2026-06-01T10:00:00Z',
    end: '2026-06-01T11:00:00Z',
    travelBeforeMinutes: 15,
    travelAfterMinutes: 20,
  })) as any;
  assert.equal(result.available, false);
});

test('disconnected calendars, reused state, and offset-less time fail closed', async (t) => {
  const { run } = await fixture(t);
  const first = (await run(user, { action: 'connect', provider: 'google' })) as any;
  await run(user, { action: 'connect', provider: 'google' });
  globalThis.fetch = async () => response({ access_token: 'g-token', expires_in: 3600 });
  await assert.rejects(
    run(user, { action: 'callback', provider: 'google', code: 'code', state: first.state }),
  );
  await run(user, { action: 'disconnect', provider: 'google' });
  await assert.rejects(
    run(user, { action: 'availability', start: '2026-06-01T10:00:00', end: '2026-06-01T11:00:00Z' }),
  );
});

test('expired access refreshes once, keeps rotation and combines calendar conflicts', async (t) => {
  const { run } = await fixture(t);
  let refreshes = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('token')) {
      const body = String(init?.body);
      if (body.includes('grant_type=refresh_token')) {
        refreshes++;
        assert.match(body, /refresh_token=old/);
        return response({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600 });
      }
      return response({
        access_token: 'access',
        refresh_token: 'old',
        expires_in: String(url).includes('googleapis') ? 5 : 3600,
      });
    }
    if (String(url).includes('freeBusy')) {
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fresh');
      return response({ calendars: { primary: { busy: [] } } });
    }
    return response({ value: [{ showAs: 'busy', isCancelled: false }] });
  };
  for (const provider of ['google', 'microsoft']) {
    const { state } = (await run(user, { action: 'connect', provider })) as { state: string };
    await run(user, { action: 'callback', provider, state, code: 'sample' });
  }
  for (let i = 0; i < 2; i++) {
    const result = (await run(user, {
      action: 'availability',
      start: '2026-12-25T10:00:00+08:00',
      end: '2026-12-25T11:00:00+08:00',
    })) as { available: boolean; providers: unknown[] };
    assert.equal(result.available, false);
    assert.equal(result.providers.length, 2);
  }
  assert.equal(refreshes, 1);
});
