import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import type { TestContext } from 'node:test';
import fastify from 'fastify';
import pg from 'pg';
import { currentUser, registerAuth } from '../../apps/platform/auth.ts';
import { createFirstAdmin } from '../../apps/platform/bootstrap.ts';
import { openDatabase } from '../../apps/platform/db.ts';

const accountPassword = 'synthetic account phrase';
const adminPassword = 'synthetic admin phrase';
const testDatabase = process.env.VECTOR_TEST_DATABASE_URL;

async function fixture(t: TestContext) {
  const control = new pg.Pool({ connectionString: testDatabase });
  const schema = 'auth_test_' + randomUUID().replaceAll('-', '');
  await control.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    await control.query(`DROP SCHEMA ${schema} CASCADE`);
    await control.end();
  });

  const url = new URL(testDatabase!);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const original = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url.toString();
  let pool;
  try {
    pool = await openDatabase();
    const second = await openDatabase();
    await second.end();
  } finally {
    if (original === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = original;
  }

  const app = fastify();
  await registerAuth(app, pool);
  t.after(async () => {
    await app.close();
    await pool.end();
  });
  assert.equal(await createFirstAdmin(pool, ' Admin@Example.invalid ', adminPassword), true);
  const post = (path: string, payload?: Record<string, unknown>, cookie?: string) =>
    app.inject({ method: 'POST', url: '/api/v1' + path, payload, headers: cookie ? { cookie } : {} });
  const admin = await post('/auth/login', { email: 'ADMIN@example.invalid', password: adminPassword });
  assert.equal(admin.statusCode, 200);
  assert.equal(admin.json().user.role, 'admin');
  assert.equal(admin.json().user.email, 'admin@example.invalid');
  const adminCookie = String(admin.headers['set-cookie']).split(';')[0];
  return { app, pool, post, adminCookie };
}

test('invites are admin-only, stored hashed, single-use and issue a secure session', { skip: !testDatabase }, async t => {
  const origin = process.env.PUBLIC_ORIGIN;
  process.env.PUBLIC_ORIGIN = 'https://example.invalid';
  t.after(() => {
    if (origin === undefined) delete process.env.PUBLIC_ORIGIN;
    else process.env.PUBLIC_ORIGIN = origin;
  });
  const { app, pool, post, adminCookie } = await fixture(t);
  assert.equal(await createFirstAdmin(pool, 'second@example.invalid', adminPassword), false);
  assert.equal((await post('/admin/invitations', { email: 'member@example.invalid' })).statusCode, 401);
  const created = await post('/admin/invitations', { email: ' Member@Example.invalid ' }, adminCookie);
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.headers['cache-control'], 'no-store');
  const { id, email, token, expiresAt } = created.json();
  assert.equal(email, 'member@example.invalid');
  assert.match(token, /^[\w-]{43}$/);
  assert.ok(Date.parse(expiresAt) > Date.now());
  const stored = await pool.query('SELECT token_hash FROM invitations WHERE id = $1', [id]);
  assert.equal(stored.rows[0].token_hash, createHash('sha256').update(token).digest('hex'));
  const preview = await post('/auth/invitation', { token });
  assert.equal(preview.statusCode, 200);
  assert.equal(preview.headers['cache-control'], 'no-store');
  assert.equal(preview.headers['set-cookie'], undefined);
  assert.deepEqual(preview.json(), { maskedEmail: 'm•••@e•••' });
  const duplicate = await post('/admin/invitations', { email }, adminCookie);
  assert.equal(duplicate.statusCode, 409);

  const responses = await Promise.all(Array.from({ length: 2 }, () =>
    post('/auth/accept', { token, password: accountPassword })));
  assert.deepEqual(responses.map(response => response.statusCode).sort(), [200, 404]);
  const usedPreview = await post('/auth/invitation', { token });
  assert.equal(usedPreview.statusCode, 404);
  assert.equal(usedPreview.body, (await post('/auth/invitation', { token: 'A'.repeat(43) })).body);
  const accepted = responses.find(response => response.statusCode === 200)!;
  const user = accepted.json().user;
  assert.equal(user.status, 'active');
  assert.equal(user.role, 'user');
  assert.equal(user.email, email);
  assert.match(user.id, /^[\da-f-]{36}$/);
  const cookie = String(accepted.headers['set-cookie']);
  assert.match(cookie, /HttpOnly; SameSite=Strict; Max-Age=43200; Secure/);
  const session = cookie.split(';')[0];
  const sessionRecord = await pool.query('SELECT token_hash FROM sessions WHERE user_id = $1', [user.id]);
  assert.equal(sessionRecord.rows[0].token_hash, createHash('sha256').update(session.split('=')[1]).digest('hex'));
  const userRecord = await pool.query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
  assert.match(userRecord.rows[0].password_hash, /^\$argon2id\$/);
  const me = await app.inject({ url: '/api/v1/auth/me', headers: { cookie: session } });
  assert.deepEqual(me.json(), { user });
  assert.equal((await app.inject({ url: '/api/v1/admin/invitations', headers: { cookie: session } })).statusCode, 403);

  const invitations = await app.inject({ url: '/api/v1/admin/invitations', headers: { cookie: adminCookie } });
  const listed = invitations.json().invitations[0];
  assert.equal(listed.id, id);
  assert.ok(listed.acceptedAt);
  assert.equal('tokenHash' in listed, false);
  assert.equal('token' in listed, false);
  const logout = await post('/auth/logout', undefined, session);
  assert.match(String(logout.headers['set-cookie']), /Max-Age=0/);
  assert.equal(await currentUser(pool, session), null);
});

test('revoked and expired invites cannot be used; suspended and expired sessions cannot sign in', { skip: !testDatabase }, async t => {
  const { app, pool, post, adminCookie } = await fixture(t);
  const revoked = (await post('/admin/invitations', { email: 'revoked@example.invalid' }, adminCookie)).json();
  const removed = await app.inject({
    method: 'DELETE', url: '/api/v1/admin/invitations/' + revoked.id, headers: { cookie: adminCookie },
  });
  assert.deepEqual(removed.json(), { ok: true });
  assert.equal((await post('/auth/invitation', { token: revoked.token })).statusCode, 404);
  assert.equal((await post('/auth/accept', { token: revoked.token, password: accountPassword })).statusCode, 404);

  const expired = (await post('/admin/invitations', { email: 'expired@example.invalid' }, adminCookie)).json();
  await pool.query("UPDATE invitations SET expires_at = now() - interval '1 second' WHERE id = $1", [expired.id]);
  assert.equal((await post('/auth/accept', { token: expired.token, password: accountPassword })).statusCode, 404);
  assert.equal((await post('/auth/invitation', { token: expired.token })).statusCode, 404);
  assert.equal((await post('/admin/invitations', { email: expired.email }, adminCookie)).statusCode, 201);

  const invited = (await post('/admin/invitations', { email: 'inactive@example.invalid' }, adminCookie)).json();
  const accepted = await post('/auth/accept', { token: invited.token, password: accountPassword });
  const user = accepted.json().user;
  const oldSession = String(accepted.headers['set-cookie']).split(';')[0];
  await pool.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1", [user.id]);
  assert.equal(await currentUser(pool, oldSession), null);
  const login = await post('/auth/login', { email: user.email, password: accountPassword });
  assert.equal(login.statusCode, 200);
  const activeSession = String(login.headers['set-cookie']).split(';')[0];
  await pool.query("UPDATE users SET status = 'suspended' WHERE id = $1", [user.id]);
  assert.equal(await currentUser(pool, activeSession), null);
  assert.equal((await post('/auth/login', { email: user.email, password: accountPassword })).statusCode, 401);
});

test('an unknown email is indistinguishable from bad credentials and login attempts are limited', { skip: !testDatabase }, async t => {
  const { post } = await fixture(t);
  const wrong = await post('/auth/login', { email: 'admin@example.invalid', password: accountPassword });
  const unknown = await post('/auth/login', { email: 'unknown@example.invalid', password: accountPassword });
  assert.equal(unknown.statusCode, 401);
  assert.equal(unknown.body, wrong.body);
  const attempts = await Promise.all(Array.from({ length: 10 }, () =>
    post('/auth/login', { email: 'unknown@example.invalid', password: accountPassword })));
  assert.equal(attempts.filter(response => response.statusCode === 401).length, 9);
  assert.equal(attempts.filter(response => response.statusCode === 429).length, 1);
  assert.equal(attempts.find(response => response.statusCode === 429)?.headers['retry-after'], '900');
});

test('invite previews return only a generic failure and are independently rate limited', { skip: !testDatabase }, async t => {
  const { post } = await fixture(t);
  const malformed = await post('/auth/invitation', { token: 'malformed' });
  assert.equal(malformed.statusCode, 404);
  const responses = await Promise.all(Array.from({ length: 20 }, () =>
    post('/auth/invitation', { token: 'A'.repeat(43) })));
  const failures = responses.filter(response => response.statusCode === 404);
  assert.equal(failures.length, 19);
  assert.ok(failures.every(response => response.body === malformed.body));
  const limited = responses.find(response => response.statusCode === 429);
  assert.equal(limited?.headers['retry-after'], '900');
});
