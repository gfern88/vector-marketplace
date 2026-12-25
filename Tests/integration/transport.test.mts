import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocateTrip, calculateTransport, dealValue, purchaseCeiling, selectCost } from '../../packages/transport/index.ts';

const pickup = { method:'petrol', outboundMetres:25000, returnMetres:25000, energyMilliUnitsPer100Km:8000, energyCentsPerUnit:200 } as const;
test('petrol, diesel and both EV profiles use both road legs and exact cents', () => {
  assert.deepEqual(calculateTransport(pickup),{cents:800,kind:'estimate'});
  assert.deepEqual(calculateTransport({...pickup,method:'diesel',energyMilliUnitsPer100Km:6000,energyCentsPerUnit:190}),{cents:570,kind:'estimate'});
  assert.deepEqual(calculateTransport({...pickup,method:'ev-home',energyMilliUnitsPer100Km:18000,energyCentsPerUnit:30}),{cents:270,kind:'estimate'});
  assert.deepEqual(calculateTransport({...pickup,method:'ev-public',energyMilliUnitsPer100Km:18000,energyCentsPerUnit:60}),{cents:540,kind:'estimate'});
  assert.equal(calculateTransport({...pickup,returnMetres:null}),null);
});
test('optional vehicle costs, quote and actual override', () => {
  assert.deepEqual(calculateTransport({...pickup,wear:{enabled:true,centsPerKm:10},time:{enabled:true,minutes:30,centsPerHour:2000},parking:{enabled:true,cents:300},tolls:{enabled:false,cents:null}}),{cents:2600,kind:'estimate'});
  assert.equal(calculateTransport({...pickup,parking:{enabled:true,cents:null}}),null);
  assert.deepEqual(calculateTransport({...pickup,recorded:{estimate:1500,quote:1200,actual:0}}),{cents:0,kind:'actual'});
});
test('delivery requires explicit fee, replaces estimate with actual, and excludes driving', () => {
  assert.equal(calculateTransport({method:'delivery',fee:{}}),null);
  assert.deepEqual(selectCost({quote:0}),{cents:0,kind:'quote'});
  const quote=calculateTransport({method:'delivery',fee:{quote:2000}}), actual=calculateTransport({method:'delivery',fee:{quote:2000,actual:2200}});
  assert.deepEqual(quote,{cents:2000,kind:'quote'}); assert.deepEqual(actual,{cents:2200,kind:'actual'});
  assert.deepEqual(calculateTransport({method:'delivery',fee:{estimate:2000},handover:{enabled:true,minutes:30,centsPerHour:2000}}),{cents:3000,kind:'estimate'});
  assert.equal(calculateTransport({method:'delivery',fee:{actual:2200},handover:{enabled:true,minutes:30,centsPerHour:2000}})?.kind,'estimate');
  assert.equal(dealValue(18000,10000,1000,actual!.cents).profitCents,dealValue(18000,10000,1000,quote!.cents).profitCents!-200);
});
test('shared trips split whole cents, unknown and empty trips remain explicit', () => {
  const allocations=(ids:string[],cost:number|null)=>({...allocateTrip(cost,ids).allocations});
  assert.deepEqual(allocations(['c','b','a'],3000),{a:1000,b:1000,c:1000});
  assert.deepEqual(allocations(['c','a'],3000),{a:1500,c:1500});
  assert.deepEqual(allocations(['c','a','b'],1000),{a:334,b:333,c:333});
  assert.deepEqual(allocations(['a','b'],null),{a:null,b:null});
  assert.equal(allocateTrip(3000,[]).unsuccessfulCents,3000);
  assert.equal(allocateTrip(null,[]).unsuccessfulCents,null);
  assert.throws(()=>allocateTrip(3,['a','a']));
});
test('profit, purchase-price ROI and ceiling use all costs, with unknown as a hold', () => {
  assert.deepEqual(dealValue(18000,10000,1000,1000),{profitCents:6000,roi:0.6});
  assert.equal(purchaseCeiling(18000,1000,1000,3500,3000,50000),12307);
  assert.equal(purchaseCeiling(18000,1000,1000,5000,0,50000),11000);
  assert.equal(purchaseCeiling(18000,null,0,3500,3000,50000),null);
  assert.deepEqual(dealValue(18000,0,0,0),{profitCents:18000,roi:null});
  assert.deepEqual(dealValue(18000,10000,null,0),{profitCents:null,roi:null});
  assert.throws(()=>calculateTransport({...pickup,energyCentsPerUnit:-1}));
  assert.throws(()=>dealValue(100.5,0,0,0));
});
