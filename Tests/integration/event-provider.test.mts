import assert from 'node:assert/strict';
import test from 'node:test';
import { writeEvent } from '../../apps/platform/event-provider.ts';

const event = {
  id: '521c5984-1d70-4f05-9d5f-203250a7c853',
  start: '2026-06-01T10:00:00Z',
  end: '2026-06-01T11:00:00Z',
  location: 'Fixture pickup',
  reminderMinutes: 30,
};
const originalFetch = globalThis.fetch;

test('Google create uses deterministic id and explicit reminder; update and cancel use owned remote id', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init: init! });
    return new Response(JSON.stringify({ id: event.id.replaceAll('-', '') }), { status: 200 });
  };
  const id = await writeEvent('google', 'fixture', 'create', event);
  assert.equal(id, event.id.replaceAll('-', ''));
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.reminders.useDefault, false);
  assert.equal(body.reminders.overrides[0].minutes, 30);
  assert.equal(body.location, event.location);
  await writeEvent('google', 'fixture', 'update', { ...event, remoteId: id });
  assert.equal(calls[1].init.method, 'PATCH');
  await writeEvent('google', 'fixture', 'cancel', { ...event, remoteId: id });
  assert.equal(calls[2].init.method, 'DELETE');
});

test('Microsoft create has stable transaction id and reminder; update and cancel are bounded', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init: init! });
    return new Response(JSON.stringify({ id: 'remote-event' }), { status: 201 });
  };
  assert.equal(await writeEvent('microsoft', 'fixture', 'create', event), 'remote-event');
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.transactionId, event.id);
  assert.equal(body.reminderMinutesBeforeStart, 30);
  assert.equal(body.location.displayName, event.location);
  await writeEvent('microsoft', 'fixture', 'update', { ...event, remoteId: 'remote-event' });
  assert.equal(calls[1].init.method, 'PATCH');
  assert.equal(
    await writeEvent('microsoft', 'fixture', 'cancel', { ...event, remoteId: 'remote-event' }),
    event.id,
  );
  assert.equal(calls[2].init.method, 'DELETE');
});

test('provider failures and invalid event fields fail closed', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async () => new Response('{}', { status: 403 });
  await assert.rejects(writeEvent('google', 'fixture', 'create', event));
  await assert.rejects(writeEvent('google', 'fixture', 'update', event));
  await assert.rejects(writeEvent('google', 'fixture', 'create', { ...event, location: '' }));
  await assert.rejects(writeEvent('google', 'fixture', 'create', { ...event, reminderMinutes: 99999 }));
});
