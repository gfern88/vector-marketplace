import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
test('pickup UI uses saved Australian zone and refuses ambiguous or skipped daylight times', async () => {
  const { window: w } = new JSDOM('<section id="calendars"></section>', {
    url: 'https://example.invalid/account/integrations.html',
    runScripts: 'outside-only',
  });
  const requests: Record<string, unknown>[] = [];
  w.fetch = async (url: string, o: { body: string }) => {
    const args = JSON.parse(o.body);
    if (args.action === 'availability') requests.push(args);
    return {
      ok: true,
      json: async () =>
        url.endsWith('bridge')
          ? { value: { settings: { timezone: 'Australia/Sydney' } } }
          : { providers: [{ provider: 'google', configured: true, connected: true }], available: true },
    };
  };
  w.eval(readFileSync('Web/platform/calendar.js', 'utf8'));
  await w.initCalendar({ id: 'fixture' });
  const form = w.document.querySelector('form');
  form.elements.before.value = '15';
  form.elements.after.value = '25';
  form.elements.end.value = '2026-10-04T10:00';
  for (const start of ['2026-04-05T02:30', '2026-10-04T02:30']) {
    form.elements.start.value = start;
    await form.onsubmit({ preventDefault() {} });
    assert.match(w.document.querySelector('[role=status]').textContent, /daylight saving/);
  }
  assert.equal(requests.length, 0);
  form.elements.start.value = '2026-10-04T09:30';
  await form.onsubmit({ preventDefault() {} });
  assert.deepEqual(requests, [
    {
      action: 'availability',
      start: '2026-10-03T22:30:00.000Z',
      end: '2026-10-03T23:00:00.000Z',
      travelBeforeMinutes: 15,
      travelAfterMinutes: 25,
    },
  ]);
  w.close();
});
