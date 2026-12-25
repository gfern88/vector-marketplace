import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const load = createRequire(import.meta.url);
const { pickupDraft } = load('../../Web/platform/calendar.js');
const { allowance, nextReset } = load('../../Web/platform/integrations.js');

test('a fresh pickup check carries both times and both buffers without granting consent', () => {
  const zone = 'Australia/Perth';
  const values = {
    start: '2026-12-25T10:00',
    end: '2026-12-25T11:00',
    before: '15',
    after: '30',
  };
  const availability = Object.fromEntries(Object.entries(values).map(([field, value]) => [field, { value }]));
  const booking = Object.fromEntries(Object.keys(values).map((field) => [field, { value: '' }])) as Record<
    string,
    any
  >;
  booking.confirmed = { checked: true };
  booking.location = { value: 'Draft location' };
  const draft = pickupDraft(availability, booking);
  assert(!draft.valid(zone));
  assert(draft.accept(draft.begin(zone), zone));
  assert(draft.valid(zone));
  assert(!draft.valid('Australia/Sydney'));
  assert.equal(booking.location.value, 'Draft location');
  assert.equal(booking.confirmed.checked, false);
  for (const [field, value] of Object.entries(values)) {
    assert.equal(booking[field].value, value);
    booking[field].value = '';
    assert(!draft.valid(zone));
    draft.invalidate();
    booking[field].value = value;
    assert(!draft.valid(zone));
    assert(draft.accept(draft.begin(zone), zone));
  }
  const pending = draft.begin(zone);
  booking.start.value = '2026-12-26T10:00';
  booking.confirmed.checked = true;
  draft.useBooking();
  assert.equal(availability.start.value, booking.start.value);
  assert(!draft.accept(pending, zone));
  assert(!draft.valid(zone));
  assert(!booking.confirmed.checked);
  assert(draft.accept(draft.begin(zone), zone));
  assert(draft.valid(zone));
  assert(!booking.confirmed.checked);
});

test('daily allowance distinguishes missing balances and clamps remaining amounts', () => {
  assert.equal(
    allowance('Shared billing', 1250, 125),
    'Shared billing · Daily allowance A$12.50 · Reserved A$1.25 · Remaining A$11.25',
  );
  assert.match(allowance('Workspace', 0, 50), /Remaining A\$0.00/);
  assert.match(allowance('Shared billing', null, 0), /No daily limit configured/);
  assert.match(allowance('Workspace', 1250, undefined), /Balance unavailable/);
});
test('one midnight UTC reset uses each local offset including summer time', () => {
  const reset = '2026-12-26T00:00:00Z';
  assert.match(nextReset(reset, 'Australia/Perth'), /midnight UTC.*8:00.*Australia\/Perth/);
  assert.match(nextReset(reset, 'Australia/Sydney'), /11:00/);
  assert.match(nextReset(reset, 'Australia/Adelaide'), /10:30/);
  assert.match(nextReset('2026-06-25T00:00:00Z', 'Australia/Sydney'), /10:00/);
});
