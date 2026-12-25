import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(import.meta.url)('jsdom');
test('Australian settings and deal calculation use explicit values and preserve unknown delivery fee', async () => {
  const dom = new JSDOM('<body><button id="open">Open</button></body>', {
      url: 'http://localhost',
      runScripts: 'outside-only',
    }),
    w = dom.window,
    calls: any[] = [];
  w.eval(readFileSync('Web/australia.js', 'utf8'));
  const call = async (a: any) => {
    calls.push(a);
    if (a.action === 'status')
      return {
        settings: { placeId: 'perth', timezone: 'Australia/Perth', radiusKm: 35, pickup: true },
        place: { id: 'perth', name: 'Perth', state: 'WA', postcode: '6000' },
        timezones: ['Australia/Perth'],
      };
    if (a.action === 'estimate')
      return {
        tripCents: 2000,
        shareCents: 1000,
        profitCents: 5000,
        roi: 0.5,
        ceilingCents: 12000,
        source: 'delivery',
        allocations: [1000, 1000],
      };
    return {};
  };
  w.document.querySelector('#open').focus();
  await w.openAustralia(call);
  const form = w.document.querySelector('#au-estimate');
  assert.equal(form.elements.resale.value, '');
  for (const [name, value] of Object.entries({
    resale: '180',
    purchase: '100',
    other: '10',
    minProfit: '35',
    roi: '30',
    maxOffer: '120',
    itemCount: '2',
  }))
    form.elements[name].value = value;
  form.elements.method.value = 'delivery';
  form.elements.method.dispatchEvent(new w.Event('change'));
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 10));
  const req = calls.find((a: any) => a.action === 'estimate');
  assert.deepEqual(JSON.parse(JSON.stringify(req.profile)), {
    method: 'delivery',
    fee: {},
    handover: { enabled: false, minutes: null, centsPerHour: null },
  });
  assert.equal(req.resaleCents, 18000);
  assert.equal(req.minRoiBps, 3000);
  assert.match(w.document.querySelector('[data-result]').textContent, /\$50\.00/);
  form.elements.fee.value = '22.00';
  form.elements.feeType.value = 'actual';
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.at(-1).profile.fee.actual, 2200);
  w.document.querySelector('[data-close]').click();
  assert.equal(w.document.activeElement.id, 'open');
  w.close();
});
