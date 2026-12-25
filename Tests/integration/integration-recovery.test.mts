import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(import.meta.url)('jsdom');
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

for (const failure of ['ai', 'cli', 'calendar', 'automationStatus', 'booking_list']) {
  test('isolates a timeout and retries only ' + failure, async (t) => {
    const { window: w } = new JSDOM(readFileSync('Web/platform/integrations.html', 'utf8'), {
      url: 'https://example.invalid/account/integrations.html#bookings',
      runScripts: 'outside-only',
    });
    t.after(() => w.close());
    const find = (selector: string) => w.document.querySelector(selector);
    const calls: string[] = [];
    const responses: Record<string, unknown> = {
      me: { user: { id: 'fixture', role: 'user' } },
      ai: { connections: [{ provider: 'openai', source: 'personal', model: 'fixture' }] },
      cli: { codex: true, claude: false },
      automationStatus: { enabled: false, dailyCapCents: 100, sharedDailyCapCents: null },
      calendar: {
        providers: [{ provider: 'google', configured: true, connected: true, writeEnabled: true }],
      },
      bridge: { value: { settings: { timezone: 'Australia/Perth' } } },
      booking_list: { bookings: [] },
    };
    let unavailable = true;
    w.fetch = async (url: string, opts: any = {}) => {
      const { action } = JSON.parse(opts.body ?? '{}');
      const key = !action || action === 'status' ? url.split('/').pop()! : action;
      calls.push(key);
      if (unavailable && key === failure) throw new w.DOMException('Timeout', 'TimeoutError');
      return { ok: true, json: async () => responses[key] };
    };
    for (const button of w.document.querySelectorAll('button[type=submit]')) assert(button.disabled);
    for (const script of ['calendar', 'integrations'])
      w.eval(readFileSync('Web/platform/' + script + '.js', 'utf8'));
    await settle();
    assert.equal(w.document.activeElement.id, 'bookings');
    const booking = find('[data-booking-form]');
    const submit = booking.querySelector('[type=submit]');
    const spending = find('#automation-form');
    assert(submit.disabled);
    assert.equal(find('#calendars form button').disabled, failure === 'calendar');
    assert.equal(spending.querySelector('button').disabled, ['ai', 'automationStatus'].includes(failure));
    assert.equal(find('#integration-prompt-form button').disabled, false);
    assert.equal(Boolean(find('option[value="ai:openai:personal"]')), failure !== 'ai');
    assert.equal(Boolean(find('option[value="cli:codex:"]')), failure !== 'cli');
    calls.length = 0;
    for (const form of [spending, booking])
      if (form.querySelector('button').disabled)
        form.dispatchEvent(new w.Event('submit', { cancelable: true }));
    await settle();
    assert.deepEqual(calls, []);
    booking.elements.location.value = 'Draft place';
    find('textarea').value = 'Draft prompt';
    if (!spending.elements.dailyCap.disabled) spending.elements.dailyCap.value = '5.20';
    const retry = [...w.document.querySelectorAll('button')].find(
      (b: any) => !b.hidden && b.textContent.startsWith('Retry'),
    );
    unavailable = false;
    retry.click();
    await settle();
    assert.deepEqual(
      calls,
      ['calendar', 'booking_list'].includes(failure) ? ['calendar', 'bridge', 'booking_list'] : [failure],
    );
    assert.equal(booking.elements.location.value, 'Draft place');
    assert.equal(find('textarea').value, 'Draft prompt');
    if (!['ai', 'automationStatus'].includes(failure)) assert.equal(spending.elements.dailyCap.value, '5.20');
    assert(submit.disabled);
    assert(!booking.querySelector('[data-recheck]').disabled);
    assert(!spending.querySelector('button').disabled);
  });
}

test('a failed refresh revokes previous booking access while retaining the draft', async (t) => {
  const { window: w } = new JSDOM('<section id="calendars"></section>', {
    url: 'https://example.invalid/account/integrations.html',
    runScripts: 'outside-only',
  });
  t.after(() => w.close());
  let checks = 0;
  w.fetch = async (url: string, options: any) => {
    const { action } = JSON.parse(options.body);
    if (url.endsWith('/bridge'))
      return { ok: true, json: async () => ({ value: { settings: { timezone: 'Australia/Perth' } } }) };
    if (action === 'status' && ++checks === 2) throw Error('timeout');
    const result =
      action === 'status'
        ? {
            providers: [
              { provider: 'google', connected: true, configured: true, writeEnabled: checks === 1 },
            ],
          }
        : { bookings: [] };
    return { ok: true, json: async () => result };
  };
  w.eval(readFileSync('Web/platform/calendar.js', 'utf8'));
  await w.initCalendar({ id: 'fixture' });
  const form = w.document.querySelector('[data-booking-form]');
  const submit = form.querySelector('[type=submit]');
  assert(submit.disabled);
  assert(!form.querySelector('[data-recheck]').disabled);
  form.elements.location.value = 'Draft place';
  w.document.querySelector('[data-write] button').click();
  await settle();
  assert(submit.disabled);
  assert.match(w.document.querySelector('[data-health]').textContent, /Last known state/);
  w.document.querySelector('[data-retry]').click();
  await settle();
  assert.equal(checks, 3);
  assert(submit.disabled);
  assert.equal(form.elements.location.value, 'Draft place');
});
