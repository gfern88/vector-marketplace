import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(import.meta.url)('jsdom');
test('AI policy uses explicit payer, quota-only fallback and exact AUD cents', async () => {
  const dom = new JSDOM(readFileSync('Web/platform/integrations.html', 'utf8'), {
      url: 'http://localhost/account/integrations.html',
      runScripts: 'outside-only',
    }),
    w = dom.window,
    calls: any[] = [];
  w.fetch = async (url: string, opts: any = {}) => {
    const a = opts.body ? JSON.parse(opts.body) : {};
    calls.push(a);
    let value: any = {};
    if (url.endsWith('/auth/me')) value = { user: { id: 'u', role: 'user', email: 'user@example.invalid' } };
    else if (a.action === 'status' && url.endsWith('/ai'))
      value = {
        connections: [
          {
            provider: 'openai',
            source: 'personal',
            model: 'model',
            dailyCap: 10,
            usedToday: 0,
            maxRequestCostCents: 125,
          },
          { provider: 'anthropic', source: 'shared', model: 'model', dailyCap: 10, usedToday: 0 },
        ],
      };
    else if (a.action === 'status') value = {};
    else if (a.action === 'automationStatus')
      value = {
        enabled: false,
        primary: null,
        backup: null,
        fallbackEnabled: false,
        dailyCapCents: 0,
        reservedTodayCents: 0,
        sharedDailyCapCents: 500,
        activity: [],
      };
    else value = { saved: true };
    return { ok: true, json: async () => value };
  };
  w.eval(readFileSync('Web/platform/integrations.js', 'utf8'));
  await new Promise((r) => setTimeout(r, 30));
  const f = w.document.querySelector('#automation-form');
  assert.equal(f.elements.enabled.checked, false);
  assert.equal(w.document.querySelector('[name=maxRequestCost]').value, '1.25');
  f.elements.enabled.checked = true;
  f.elements.primary.value = 'openai:personal';
  f.elements.fallbackEnabled.checked = true;
  f.elements.backup.value = 'anthropic:shared';
  f.elements.dailyCap.value = '12.34';
  f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 30));
  const req = calls.find((x: any) => x.action === 'saveAutomation');
  assert.equal(req.dailyCapCents, 1234);
  assert.deepEqual(JSON.parse(JSON.stringify(req.primary)), { provider: 'openai', source: 'personal' });
  assert.deepEqual(JSON.parse(JSON.stringify(req.backup)), { provider: 'anthropic', source: 'shared' });
  assert.equal(req.fallbackEnabled, true);
  w.close();
});
test('admin shared cap accepts exact cents and rejects invalid decimals', async () => {
  const dom = new JSDOM(readFileSync('Web/platform/integrations.html', 'utf8'), {
      url: 'http://localhost/account/integrations.html',
      runScripts: 'outside-only',
    }),
    w = dom.window,
    calls: any[] = [];
  w.fetch = async (url: string, opts: any = {}) => {
    const a = opts.body ? JSON.parse(opts.body) : {};
    calls.push(a);
    const value = url.endsWith('/auth/me')
      ? { user: { id: 'admin', role: 'admin', email: 'admin@example.invalid' } }
      : a.action === 'status'
        ? { connections: [] }
        : a.action === 'automationStatus'
          ? { sharedDailyCapCents: null }
          : { saved: true };
    return { ok: true, json: async () => value };
  };
  w.eval(readFileSync('Web/platform/integrations.js', 'utf8'));
  await new Promise((r) => setTimeout(r, 30));
  const f = w.document.querySelector('#shared-cap-form');
  assert.equal(w.document.querySelector('#ai-shared-cap').hidden, false);
  assert.equal(f.elements.dailyCap.value, '');
  f.elements.dailyCap.value = '0.001';
  f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(
    calls.some((x: any) => x.action === 'saveSharedCap'),
    false,
  );
  f.elements.dailyCap.value = '23.09';
  f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.find((x: any) => x.action === 'saveSharedCap').dailyCapCents, 2309);
  w.close();
});
