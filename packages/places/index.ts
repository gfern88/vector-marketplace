import { readFileSync } from 'node:fs';

export type Place = {
  id: string;
  name: string;
  state: string;
  postcode: string;
  lat: number | null;
  lon: number | null;
  timezone: string;
  postalOnly: boolean;
};

function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const places = readFileSync(new URL('./places.tsv', import.meta.url), 'utf8')
  .trimEnd()
  .split('\n')
  .map((line) => {
    const [state, postcode, name, timezone, postal, lat, lon] = line.split('\t');
    const id = `au:${state.toLowerCase()}:${postcode}:${encodeURIComponent(name.toLowerCase())}`;
    const place: Place = {
      id,
      state,
      postcode,
      name,
      timezone,
      postalOnly: postal === '1',
      lat: lat ? Number(lat) : null,
      lon: lon ? Number(lon) : null,
    };
    const label = normalize(name);
    return { place, label, terms: `${label} ${state.toLowerCase()} ${postcode}`.split(' ') };
  });
const byId = new Map(places.map(({ place }) => [place.id, place]));

export function placeById(id: string): Place | undefined {
  const place = byId.get(id);
  return place && { ...place };
}

export function searchPlaces(query: string): Place[] {
  if (typeof query !== 'string' || query.length > 160) return [];
  const value = normalize(query);
  if (!value) return [];
  const words = value.split(' ');
  const hits = places.flatMap(({ place, label, terms }) => {
    if (!words.every((word) => terms.some((term) => term.startsWith(word)))) return [];
    const score = label === value || place.postcode === value ? 0 : label.startsWith(value) ? 1 : 2;
    return [{ place, score }];
  });
  hits.sort(
    (a, b) =>
      a.score - b.score ||
      Number(a.place.postalOnly) - Number(b.place.postalOnly) ||
      a.place.name.localeCompare(b.place.name, 'en-AU') ||
      a.place.state.localeCompare(b.place.state) ||
      a.place.postcode.localeCompare(b.place.postcode),
  );
  return hits.slice(0, 50).map(({ place }) => ({ ...place }));
}

// Manual entries carry no coordinates. Reject known postal service codes,
// including postal-only records within a mixed postcode.
const physicalCodes = new Set(
  places.filter(({ place }) => !place.postalOnly).map(({ place }) => place.postcode),
);
const postalCodes = new Set(
  places.filter(({ place }) => place.postalOnly).map(({ place }) => place.postcode),
);
export function manualPlace(value: unknown, timezone: string): Place {
  const { name, state, postcode } = (value ?? {}) as Partial<Place>;
  if (
    typeof name !== 'string' ||
    !/^\p{L}[\p{L}\p{M} .’'-]{0,79}$/u.test(name.trim()) ||
    typeof state !== 'string' ||
    !['ACT', 'NSW', 'NT', 'QLD', 'SA', 'TAS', 'VIC', 'WA'].includes(state) ||
    typeof postcode !== 'string' ||
    !/^\d{4}$/.test(postcode) ||
    postcode === '0000'
  )
    throw Error('Enter a locality name, Australian state or territory and four-digit postcode.');
  if (
    (postalCodes.has(postcode) && !physicalCodes.has(postcode)) ||
    places.some(
      ({ place, label }) => place.postcode === postcode && place.postalOnly && label === normalize(name),
    )
  )
    throw Error('Choose a physical locality, not a postal service.');
  return {
    id: 'manual',
    name: name.trim(),
    state,
    postcode,
    timezone,
    postalOnly: false,
    lat: null,
    lon: null,
  };
}
