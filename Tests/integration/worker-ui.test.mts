import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');

test('platform worker requires consent and safely renders queue controls', async (t) => {
  const dom = new JSDOM(
    '<!doctype html><body><main id="dashboard">Inventory</main><div class="mp-sample"></div></body>',
    { url: 'http://localhost/', runScripts: 'outside-only' },
  );
  const w = dom.window;
  t.after(() => w.close());
  w.VECTOR_PLATFORM = true;
  w.VECTOR_WORKSPACE_ID = 'workspace';
  let calls: any[] = [];
  w.fetch = async (_url: string, options: any) => {
    const req = JSON.parse(options.body);
    calls.push(req);
    assert.equal(options.headers['X-Vector-Workspace'], 'workspace');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        value: {
          place: { name: 'Perth', state: 'WA', postcode: '6000' },
          settings: { radiusKm: 25, pickup: true },
          paused: false,
          reason: '',
          jobs: [
            {
              id: 'job',
              query: '<script>bad</script>',
              state: 'queued',
              items: [
                { title: '<img src=x>', url: 'https://evil.test/marketplace/item/123/' },
                { title: 'Chair', url: 'https://www.facebook.com/marketplace/item/123/' },
              ],
            },
          ],
        },
      }),
    };
  };
  w.eval(readFileSync('Web/linux.js', 'utf8'));
  w.vectorLinuxReady();
  const button = [...w.document.querySelectorAll('button')].find(
    (x: any) => x.textContent === 'Find listings',
  );
  assert(button);
  button.click();
  await new Promise((r) => setTimeout(r, 20));
  const panel = w.document.querySelector('#vector-worker');
  assert(panel);
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.equal(panel.querySelector('script'), null);
  assert.equal(panel.querySelector('img'), null);
  assert.match(panel.textContent, /Chair/);
  assert.doesNotMatch(panel.textContent, /evil.test/);
  assert.equal(panel.querySelector('a[href^="https:"]'), null);
  const form = panel.querySelector('form'),
    query = form.querySelector('[name=query]'),
    consent = form.querySelector('[name=consent]');
  query.value = 'chair';
  assert.equal(form.checkValidity(), false);
  consent.checked = true;
  assert.equal(form.checkValidity(), true);
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert(calls.some((x) => x.args.action === 'enqueue' && x.args.permission === 'find_only'));
  const cancel = [...panel.querySelectorAll('button')].find((x: any) => x.textContent === 'Cancel');
  cancel.click();
  await new Promise((r) => setTimeout(r, 20));
  assert(calls.some((x) => x.args.action === 'cancel' && x.args.id === 'job'));
  panel.querySelector('[data-pause]').click();
  await new Promise((r) => setTimeout(r, 20));
  assert(calls.some((x) => x.args.action === 'pause'));
  assert.equal(w.document.activeElement, panel.querySelector('[data-close]'));
  panel.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(w.document.activeElement, button);
  assert.equal(w.document.querySelector('#vector-worker'), null);
  assert.equal(w.document.querySelector('#dashboard').textContent, 'Inventory');
});
