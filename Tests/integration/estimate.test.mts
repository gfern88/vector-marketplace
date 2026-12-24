import test from 'node:test';
import assert from 'node:assert/strict';
import { estimate } from '../../packages/transport/estimate.ts';
const input = {
  resaleCents: 20000,
  purchaseCents: 9000,
  otherCents: 500,
  minProfitCents: 3000,
  minRoiBps: 3000,
  maxOfferCents: 12000,
  itemCount: 3,
  profile: {
    method: 'petrol',
    outboundMetres: 10000,
    returnMetres: 10000,
    energyMilliUnitsPer100Km: 10000,
    energyCentsPerUnit: 200,
  },
};
test('manual estimate allocates remainder cents deterministically', async () => {
  const r = await estimate(input);
  assert.equal(r.source, 'manual');
  assert.deepEqual(r.allocations, [134, 133, 133]);
  assert.equal(r.tripCents, 400);
});
test('unknown costs remain null', async () => {
  const r = await estimate({ ...input, profile: { method: 'petrol' } });
  assert.equal(r.source, 'unavailable');
  assert.equal(r.shareCents, null);
  assert.deepEqual(r.allocations, [null, null, null]);
});
test('invalid values reject', async () => {
  await assert.rejects(estimate({ ...input, itemCount: 0 }));
  await assert.rejects(estimate({ ...input, resaleCents: -1 }));
});

import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { australianWorkspace, timezones } from '../../apps/api/australia.ts';
import { searchPlaces } from '../../packages/places/index.ts';

test('routing uses a fixed server, calculates both legs and withholds totals if either fails', async (t) => {
  const previous = process.env.VECTOR_OSRM_URL;
  const requests: string[] = [];
  let fault = '';
  const router = createServer((req, res) => {
    requests.push(req.url!);
    const outbound = req.url!.startsWith('/route/v1/driving/115.8606,-31.9511;');
    if (!outbound && fault === 'redirect') return res.writeHead(302, { Location: '/other' }).end();
    res.end(
      JSON.stringify({
        code: outbound ? 'Ok' : fault || 'Ok',
        routes: [{ distance: outbound ? 10000 : 15000 }],
      }),
    );
  });
  router.listen(0, '127.0.0.1');
  await once(router, 'listening');
  const db = new DatabaseSync(':memory:');
  t.after(() => {
    router.close();
    db.close();
    if (previous === undefined) delete process.env.VECTOR_OSRM_URL;
    else process.env.VECTOR_OSRM_URL = previous;
  });
  const address = router.address();
  assert(address && typeof address !== 'string');
  process.env.VECTOR_OSRM_URL = 'http://127.0.0.1:' + address.port;
  const au = australianWorkspace(db);
  const home = searchPlaces('Perth WA 6000')[0],
    dest = searchPlaces('West Perth 6005')[0];
  const settings = {
    placeId: home.id,
    radiusKm: 35,
    pickup: true,
    timezone: 'Australia/Perth',
    profile: input.profile,
  };
  await au.command({ action: 'save', settings });
  assert.equal(australianWorkspace(db).area()?.postcode, '6000');
  const run = async () =>
    (await au.command({ ...input, action: 'estimate', destinationId: dest.id })) as Awaited<
      ReturnType<typeof estimate>
    >;
  const value = await run();
  assert.equal(value.source, 'osrm');
  assert.deepEqual(requests, [
    '/route/v1/driving/115.8606,-31.9511;115.845,-31.9466?overview=false',
    '/route/v1/driving/115.845,-31.9466;115.8606,-31.9511?overview=false',
  ]);
  assert.equal(value.outboundMetres, 10000);
  assert.equal(value.returnMetres, 15000);
  assert.deepEqual(value.allocations, [167, 167, 166]);
  assert.equal(value.profitCents, 10333);
  for (fault of ['NoRoute', 'redirect']) {
    const missing = await run();
    assert.equal(missing.source, 'unavailable');
    assert.equal(missing.profitCents, null);
    assert.equal(missing.ceilingCents, null);
  }
  assert(!requests.includes('/other'));
  for (const bad of [
    { timezone: 'UTC' },
    { placeId: searchPlaces('0200')[0].id },
    { radiusKm: -1 },
    { pickup: 1 },
    { profile: { method: 'fuel' } },
  ]) {
    await assert.rejects(au.command({ action: 'save', settings: { ...settings, ...bad } }));
  }
  await assert.rejects(au.command({ ...input, action: 'estimate', origin: { lat: 1, lon: 2 } }));
  await assert.rejects(estimate({ ...input, profile: { method: 'petrol', parking: { enabled: 'false' } } }));
});

test('Australian zones include quarter-hour offsets and Lord Howe daylight saving', () => {
  for (const timeZone of timezones) new Intl.DateTimeFormat('en-AU', { timeZone });
  const clock = (timeZone: string, month: string) =>
    new Intl.DateTimeFormat('en-AU', {
      timeZone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date('2026-' + month + '-10T00:00:00Z'));
  assert.equal(clock('Australia/Eucla', '01'), '08:45');
  assert.equal(clock('Australia/Lord_Howe', '01'), '11:00');
  assert.equal(clock('Australia/Lord_Howe', '07'), '10:30');
  assert.equal(clock('Australia/Darwin', '07'), '09:30');
});

test('missing locality uses a four-digit postcode and cannot supply route coordinates', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const au = australianWorkspace(db);
  const save = (postcode: string) =>
    au.command({
      action: 'save',
      settings: {
        placeId: 'manual',
        manual: { name: 'Example Point', state: 'NT', postcode, lat: 0, lon: 0 },
        timezone: 'Australia/Darwin',
        radiusKm: 20,
        pickup: false,
      },
    });
  for (const invalid of ['801', '0801', '0000', '00x0']) await assert.rejects(save(invalid));
  await save('0800');
  assert.deepEqual(au.area(), { name: 'Example Point', state: 'NT', postcode: '0800', radiusKm: 20 });
  assert.equal(au.status().place?.lat, null);
  await assert.rejects(
    au.command({ ...input, action: 'estimate', destinationId: searchPlaces('Darwin 0800')[0].id }),
  );
});
