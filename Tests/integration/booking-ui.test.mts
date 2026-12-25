import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(import.meta.url)('jsdom');
test('calendar booking is opt-in and requires explicit confirmed pickup details', async () => {
  const dom = new JSDOM('<section id="calendars" hidden></section>', {
      url: 'http://localhost/account/integrations.html',
      runScripts: 'outside-only',
    }),
    w = dom.window,
    calls: any[] = [];
  w.fetch = async (url: string, options: any) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    let value: any = {};
    if (url.endsWith('/bridge')) value = { value: { settings: { timezone: 'Australia/Perth' } } };
    else if (body.action === 'status')
      value = { providers: [{ provider: 'google', configured: true, connected: true, writeEnabled: true }] };
    else if (body.action === 'availability') value = { available: true };
    else if (body.action === 'booking_list') value = { bookings: [] };
    else value = { saved: true };
    return { ok: true, json: async () => value };
  };
  w.eval(readFileSync('Web/platform/calendar.js', 'utf8'));
  await w.initCalendar({ id: 'u' });
  const f = w.document.querySelector('[data-booking-form]');
  assert(f);
  assert.equal(f.elements.confirmed.checked, false);
  for (const [k, v] of Object.entries({
    provider: 'google',
    start: '2026-12-26T10:00',
    end: '2026-12-26T11:00',
    location: 'Test pickup',
    price: '123.45',
    reference: 'conversation-ref',
    before: '15',
    after: '20',
    reminder: '30',
  }))
    f.elements[k].value = v;
  f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    calls.some((x: any) => x.action === 'booking_create'),
    false,
  );
  assert(f.querySelector('[type=submit]').disabled);
  f.querySelector('[data-recheck]').click();
  await new Promise((r) => setImmediate(r));
  assert.equal(f.elements.confirmed.checked, false);
  f.elements.confirmed.checked = true;
  f.elements.confirmed.dispatchEvent(new w.Event('input', { bubbles: true }));
  f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 20));
  const req = calls.find((x: any) => x.action === 'booking_create');
  assert.equal(req.agreedPriceCents, 12345);
  assert.equal(req.start, '2026-12-26T02:00:00.000Z');
  assert.equal(req.evidence.kind, 'user-confirmed');
  assert.equal(req.evidence.reference, 'conversation-ref');
  assert.equal(req.travelBeforeMinutes, 15);
  assert.match(req.idempotencyKey, /^[0-9a-f-]{36}$/);
  w.close();
});
test('rescheduling rejects overlap and cancellation requires a separate confirmation', async () => {
  const dom = new JSDOM('<section id="calendars" hidden></section>', {
      url: 'http://localhost/account/integrations.html',
      runScripts: 'outside-only',
    }),
    w = dom.window,
    calls: any[] = [];
  w.confirm = () => true;
  w.fetch = async (url: string, options: any) => {
    const a = JSON.parse(options.body);
    calls.push(a);
    let value: any = {};
    if (url.endsWith('/bridge')) value = { value: { settings: { timezone: 'Australia/Perth' } } };
    else if (a.action === 'status')
      value = { providers: [{ provider: 'google', configured: true, connected: true, writeEnabled: true }] };
    else if (a.action === 'availability') value = { available: true };
    else if (a.action === 'booking_list')
      value = {
        bookings: [
          {
            bookingId: 'b',
            provider: 'google',
            status: 'confirmed',
            start: '2026-12-26T02:00:00Z',
            end: '2026-12-26T03:00:00Z',
            location: 'Pickup',
            agreedPriceCents: 1000,
            travelBeforeMinutes: 15,
            travelAfterMinutes: 15,
            reminderMinutes: 30,
          },
        ],
      };
    else value = { saved: true };
    return { ok: true, json: async () => value };
  };
  w.eval(readFileSync('Web/platform/calendar.js', 'utf8'));
  await w.initCalendar({ id: 'u' });
  [...w.document.querySelectorAll('button')].find((b: any) => b.textContent === 'Reschedule').click();
  const f = w.document.querySelector('[data-booking-form]');
  f.elements.reference.value = 'ref';
  assert(f.querySelector('[type=submit]').disabled);
  f.querySelector('[data-recheck]').click();
  await new Promise((r) => setImmediate(r));
  assert.equal(f.elements.confirmed.checked, false);
  f.elements.confirmed.checked = true;
  f.elements.confirmed.dispatchEvent(new w.Event('input', { bubbles: true }));
  f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    calls.some((a: any) => a.action === 'booking_reschedule'),
    false,
  );
  assert.match(w.document.querySelector('[data-booking-status]').textContent, /overlap/);
  [...w.document.querySelectorAll('button')].find((b: any) => b.textContent === 'Cancel booking').click();
  await new Promise((r) => setTimeout(r, 20));
  const cancel = calls.find((a: any) => a.action === 'booking_cancel');
  assert.equal(cancel.bookingId, 'b');
  assert.equal(cancel.evidence.kind, 'user-confirmed');
  w.close();
});
