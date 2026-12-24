import test from 'node:test';import assert from 'node:assert/strict';import {estimate} from '../../packages/transport/estimate.ts';
const input={resaleCents:20000,purchaseCents:9000,otherCents:500,minProfitCents:3000,minRoiBps:3000,maxOfferCents:12000,itemCount:3,profile:{method:'petrol',outboundMetres:10000,returnMetres:10000,energyMilliUnitsPer100Km:10000,energyCentsPerUnit:200}};
test('manual estimate allocates remainder cents deterministically',async()=>{const r=await estimate(input);assert.equal(r.source,'manual');assert.deepEqual(r.allocations,[134,133,133]);assert.equal(r.tripCents,400)});
test('unknown costs remain null',async()=>{const r=await estimate({...input,profile:{method:'petrol'}});assert.equal(r.source,'unavailable');assert.equal(r.shareCents,null);assert.deepEqual(r.allocations,[null,null,null])});
test('invalid values reject',async()=>{await assert.rejects(estimate({...input,itemCount:0}));await assert.rejects(estimate({...input,resaleCents:-1}))});
