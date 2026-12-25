import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import nodeTest, { type TestContext } from 'node:test';
import pg from 'pg';
import { calendars } from '../../apps/platform/calendars.ts';

const database = process.env.VECTOR_TEST_DATABASE_URL;
const test = database ? nodeTest : nodeTest.skip;
const owner = { id: '00000000-0000-4000-8000-000000000201', role: 'user' };
const other = { id: '00000000-0000-4000-8000-000000000202', role: 'user' };
const originalFetch = globalThis.fetch;

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

async function fixture(t: TestContext) {
  const admin = new pg.Pool({ connectionString: database! });
  const schema = 'booking_test_' + randomUUID().replaceAll('-', '');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(database!);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const pool = new pg.Pool({ connectionString: url.toString() });
  await pool.query(`CREATE TABLE users(id uuid PRIMARY KEY, status text NOT NULL)`);
  await pool.query('INSERT INTO users(id,status) VALUES($1,$2),($3,$4)', [
    owner.id,
    'active',
    other.id,
    'active',
  ]);
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  process.env.GOOGLE_CLIENT_ID = 'booking-google';
  process.env.GOOGLE_CLIENT_SECRET = 'fixture-secret';
  const seal = (scope: string, plain: string) => `${scope}|${Buffer.from(plain).toString('base64')}`;
  const open = (scope: string, cipher: string) => {
    assert.ok(cipher.startsWith(`${scope}|`));
    return Buffer.from(cipher.slice(scope.length + 1), 'base64').toString();
  };
  return { pool, run: calendars(pool as any, seal, open, 'https://fixture.invalid') };
}

async function connectWrite(run: (u: any, a: any) => Promise<any>) {
  const auth = await run(owner, { action: 'calendar_booking_enable', provider: 'google', enabled: true });
  assert.ok(auth.state.length >= 32);
  const url = new URL(auth.authorizationUrl);
  assert.equal(
    url.searchParams.get('scope')?.split(' ').includes('https://www.googleapis.com/auth/calendar.events'),
    true,
  );
  globalThis.fetch = async (input) =>
    String(input) === 'https://oauth2.googleapis.com/token'
      ? json({ access_token: 'booking-token', refresh_token: 'booking-refresh', expires_in: 3600 })
      : json({});
  await run(owner, { action: 'callback', provider: 'google', code: 'synthetic-code', state: auth.state });
}

const details = {
  provider: 'google',
  start: new Date(Date.now() + 86400000).toISOString(),
  end: new Date(Date.now() + 90000000).toISOString(),
  location: 'Fixture pickup',
  agreedPriceCents: 12500,
  evidence: { kind: 'user-confirmed', confirmedAt: new Date().toISOString(), reference: 'thread-fixture-42' },
  travelBeforeMinutes: 20,
  travelAfterMinutes: 30,
  reminderMinutes: 60,
  idempotencyKey: '50100000-0000-4000-8000-000000000001',
};

test('explicit write consent creates one app-owned pickup, lists it and idempotently cancels it', async (t) => {
  const { run } = await fixture(t);
  await connectWrite(run);
  globalThis.fetch = async (input, init) => {
    const u = String(input);
    if (u.includes('/freeBusy')) return json({ calendars: { primary: { busy: [] } } });
    if (u.endsWith('/events')) return json({ id: JSON.parse(String(init?.body)).id });
    if (u.includes('/events/')) return new Response(null, { status: 204 });
    throw Error('unexpected provider request ' + u);
  };
  const created = await run(owner, { action: 'booking_create', ...details });
  assert.equal(created.status, 'confirmed');
  const again = await run(owner, { action: 'booking_create', ...details });
  assert.equal(again.bookingId, created.bookingId);
  const listed = await run(owner, { action: 'booking_list' });
  assert.equal(listed.bookings.length, 1);
  assert.equal(listed.bookings[0].agreedPriceCents, 12500);
  const cancelled = await run(owner, {
    action: 'booking_cancel',
    bookingId: created.bookingId,
    evidence: details.evidence,
  });
  assert.equal(cancelled.status, 'cancelled');
});

test('write disable and foreign owner or uncertain availability prevent writes', async (t) => {
  const { run } = await fixture(t);
  await connectWrite(run);
  globalThis.fetch = async (input) =>
    String(input).includes('/freeBusy')
      ? json({ calendars: { primary: { busy: [{ start: details.start, end: details.end }] } } })
      : json({ id: 'never-created' });
  await assert.rejects(run(other, { action: 'booking_create', ...details }));
  await assert.rejects(run(owner, { action: 'booking_create', ...details }));
  await run(owner, { action: 'calendar_booking_enable', provider: 'google', enabled: false });
  await assert.rejects(run(owner, { action: 'booking_create', ...details }));
});

test('ownership, travel buffers, rescheduling, and revocation are checked at dispatch', async (t) => {
  const { run } = await fixture(t);
  await connectWrite(run);
  const writes: string[] = [];
  let revoke = false;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('freeBusy')) {
      if (revoke) await run(owner, { action: 'calendar_booking_enable', provider: 'google', enabled: false });
      return json({ calendars: { primary: { busy: [] } } });
    }
    writes.push(init!.method!);
    const body = JSON.parse(String(init!.body));
    if (init?.method === 'POST') {
      assert.equal(Date.parse(body.start.dateTime), Date.parse(details.start) - 1200000);
      assert.equal(Date.parse(body.end.dateTime), Date.parse(details.end) + 1800000);
    }
    return json({ id: body.id || 'fixture' });
  };
  const first = (await run(owner, { ...details, action: 'booking_create' })) as any;
  await assert.rejects(
    run(other, { action: 'booking_cancel', bookingId: first.bookingId, evidence: details.evidence }),
  );
  await assert.rejects(run(owner, { ...details, action: 'booking_create', idempotencyKey: randomUUID() }));
  const change = {
    ...details,
    action: 'booking_reschedule',
    bookingId: first.bookingId,
    idempotencyKey: randomUUID(),
    start: new Date(Date.now() + 172800000).toISOString(),
    end: new Date(Date.now() + 176400000).toISOString(),
  };
  const moved = (await run(owner, change)) as any;
  assert.equal(moved.start, change.start);
  await run(owner, change);
  revoke = true;
  await assert.rejects(run(owner, { ...details, idempotencyKey: randomUUID(), action: 'booking_create' }));
  assert.deepEqual(writes, ['POST', 'PATCH']);
});

test('ambiguous provider failure cannot send the same calendar write twice', async (t) => {
  const { run } = await fixture(t);
  await connectWrite(run);
  let attempts = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('freeBusy')) return json({ calendars: { primary: { busy: [] } } });
    attempts++;
    throw Error('synthetic disconnect');
  };
  const request = { action: 'booking_create', ...details };
  await run(owner, request).catch(() => {});
  const replay = (await run(owner, request)) as any;
  assert.equal(replay.status, 'review');
  assert.equal(attempts, 1);
});
