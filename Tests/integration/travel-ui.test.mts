import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
test('shared travel replaces estimates and records deterministic cents without duplicate costs', () => {
  const rows = [1, 2, 3].map((id) => ({
    id,
    name: 'Item ' + id,
    view: 'Stock',
    qty: 1,
    offer: 10,
    resale: 50,
    costs: 0,
  }));
  const context: any = {
    rows,
    nativeState: {},
    window: {},
    renderInventory() {},
    renderAnalytics() {},
    settings: false,
    view: 'Stock',
    document: { querySelectorAll: () => [] },
    crypto: { randomUUID: () => 'trip' },
    saveSoon() {},
    render() {},
    money: (n: number) => '$' + n,
    nextID: () => 4,
  };
  vm.createContext(context);
  vm.runInContext(readFileSync('Web/travel.js', 'utf8'), context);
  const api = context.window.vectorTravel,
    args = {
      itemCount: 3,
      profile: { method: 'delivery', fee: { estimate: 1000 }, handover: { enabled: false } },
    };
  api.save({ context: { rowId: 1 }, ids: [3, 1, 2], args, result: { tripCents: 1000 } });
  assert.deepEqual(
    rows.map((r: any) => r.travel.shareCents),
    [334, 333, 333],
  );
  const preview = api.preview({ ids: [3, 1], args: { itemCount: 2 }, result: { tripCents: 2200 } });
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        preview.map((x: any) => ({ id: x.id, oldShare: x.oldShare, newShare: x.newShare, newNet: x.newNet })),
      ),
    ),
    [
      { id: 1, oldShare: 334, newShare: 1100, newNet: 2900 },
      { id: 3, oldShare: 333, newShare: 1100, newNet: 2900 },
      { id: 2, oldShare: 333, newShare: null, newNet: null },
    ],
  );
  assert.equal((rows[0] as any).travel.shareCents, 334, 'preview must not mutate accounting');
  api.save({
    context: { rowId: 1 },
    ids: [1, 3],
    args: {
      itemCount: 2,
      profile: { method: 'delivery', fee: { actual: 2200 }, handover: { enabled: false } },
    },
    result: { tripCents: 2200 },
  });
  assert.equal((rows[0] as any).travel.shareCents, 1100);
  assert.equal((rows[1] as any).travel, undefined);
  assert.equal((rows[2] as any).travel.kind, 'actual');
  api.save({
    context: { rowId: 1 },
    ids: [],
    args: {
      itemCount: 1,
      profile: { method: 'delivery', fee: { actual: 2200 }, handover: { enabled: false } },
    },
    result: { tripCents: 2200 },
    failedTrip: true,
  });
  assert.equal(context.nativeState.travelExpenses.trip, 2200);
  assert.equal((rows[0] as any).travel, undefined);
  assert.equal((rows[2] as any).travel, undefined);
  assert.throws(
    () =>
      api.save({
        context: { rowId: 1 },
        ids: [1],
        args: { ...args, itemCount: 2 },
        result: { tripCents: 1000 },
      }),
    /Select one/,
  );
});
