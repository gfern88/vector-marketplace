import assert from 'node:assert/strict';
import test from 'node:test';
import { placeById, searchPlaces } from '../../packages/places/index.ts';

test('finds locations across all states and territories and preserves leading zeroes', () => {
  for (const [query, state, postcode] of [
    ['Hobart TAS 7000', 'TAS', '7000'], ['Adelaide SA 5000', 'SA', '5000'],
    ['Perth WA 6000', 'WA', '6000'], ['Brisbane City QLD 4000', 'QLD', '4000'],
    ['Sydney NSW 2000', 'NSW', '2000'], ['Melbourne VIC 3000', 'VIC', '3000'],
    ['Canberra ACT 2601', 'ACT', '2601'], ['Darwin NT 0800', 'NT', '0800'],
  ]) {
    const result = searchPlaces(query)[0];
    assert.ok(result, query);
    assert.equal(result.state, state, query);
    assert.equal(result.postcode, postcode, query);
    assert.deepEqual(placeById(result.id), result);
  }
  assert.equal(placeById('unknown'), undefined);
  assert.deepEqual(searchPlaces(''), []);
});

test('offers distinct ambiguous matches and withholds postal-only and uncertain island coordinates', () => {
  const perth = searchPlaces('Perth').filter(place => place.name === 'Perth');
  assert.ok(perth.some(place => place.state === 'WA' && place.postcode === '6000'));
  assert.ok(perth.some(place => place.state === 'TAS' && place.postcode === '7300'));
  assert.equal(new Set(perth.map(place => place.id)).size, perth.length);
  for (const query of ['0200', 'Darwin 0801', 'Perth 6001']) {
    const place = searchPlaces(query)[0];
    assert.equal(place.postalOnly, true, query);
    assert.equal(place.lat, null, query);
    assert.equal(place.lon, null, query);
  }
  for (const query of ['2899', '6798', '6799']) {
    const place = searchPlaces(query)[0];
    assert.equal(place.postalOnly, false, query);
    assert.equal(place.lat, null, query);
    assert.equal(place.lon, null, query);
  }
});

test('handles IANA timezone exceptions without treating an entire postcode as one zone', () => {
  for (const [query, timezone] of [
    ['Broken Hill 2880', 'Australia/Broken_Hill'],
    ['Lord Howe Island 2898', 'Australia/Lord_Howe'],
    ['Eucla 6443', 'Australia/Eucla'],
    ['Norseman 6443', 'Australia/Perth'],
    ['2899', 'Pacific/Norfolk'],
    ['6798', 'Indian/Christmas'],
    ['6799', 'Indian/Cocos'],
  ]) {
    const place = searchPlaces(query)[0];
    assert.equal(place.timezone, timezone, query);
    assert.doesNotThrow(() => new Intl.DateTimeFormat('en-AU', { timeZone: place.timezone }));
  }
});
