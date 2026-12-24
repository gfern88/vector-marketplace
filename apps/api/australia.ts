import type { DatabaseSync } from 'node:sqlite';
import { manualPlace, placeById, searchPlaces, type Place } from '../../packages/places/index.ts';
import { estimate, validateProfile } from '../../packages/transport/estimate.ts';

export const timezones = [
  'Australia/Adelaide',
  'Australia/Brisbane',
  'Australia/Broken_Hill',
  'Australia/Darwin',
  'Australia/Eucla',
  'Australia/Hobart',
  'Australia/Lindeman',
  'Australia/Lord_Howe',
  'Australia/Melbourne',
  'Australia/Perth',
  'Australia/Sydney',
  'Indian/Christmas',
  'Indian/Cocos',
  'Pacific/Norfolk',
  'Antarctica/Macquarie',
  'Antarctica/Casey',
  'Antarctica/Davis',
  'Antarctica/Mawson',
];
type Settings = {
  placeId: string;
  manual?: Pick<Place, 'name' | 'state' | 'postcode'>;
  timezone: string;
  radiusKm: number;
  pickup: boolean;
  profile?: ReturnType<typeof validateProfile>;
};
export type Area = { name: string; state: string; postcode: string; radiusKm: number };

function validate(value: unknown): Settings {
  if (!value || typeof value !== 'object' || JSON.stringify(value).length > 8192)
    throw Error('Invalid preferences.');
  const p = value as Record<string, unknown>;
  if (typeof p.timezone !== 'string' || !timezones.includes(p.timezone))
    throw Error('Choose an Australian time zone.');
  const place =
    p.placeId === 'manual'
      ? manualPlace(p.manual, p.timezone)
      : typeof p.placeId === 'string' && placeById(p.placeId);
  if (!place || place.postalOnly) throw Error('Choose a physical locality, not a postal service.');
  if (typeof p.radiusKm !== 'number' || !Number.isInteger(p.radiusKm) || p.radiusKm < 1 || p.radiusKm > 500)
    throw Error('Choose a whole radius from 1 to 500 km.');
  if (typeof p.pickup !== 'boolean') throw Error('Set local pickup availability.');
  return {
    placeId: place.id,
    ...(place.id === 'manual'
      ? { manual: { name: place.name, state: place.state, postcode: place.postcode } }
      : {}),
    timezone: p.timezone,
    radiusKm: p.radiusKm,
    pickup: p.pickup,
    ...(p.profile === undefined ? {} : { profile: validateProfile(p.profile) }),
  };
}

function point(place?: Place | null) {
  if (!place || place.postalOnly || place.lat === null || place.lon === null)
    throw Error('This locality has no usable map point. Enter driving distances manually.');
  return { lat: place.lat, lon: place.lon };
}

export function estimateDeal(args: Record<string, unknown>, home?: Place | null) {
  if ('origin' in args || 'destination' in args) throw Error('Choose a locality from the directory.');
  if (args.destinationId === undefined) return estimate(args);
  if (typeof args.destinationId !== 'string' || !home || args.destinationId === home.id)
    throw Error('Enter driving distances manually for a trip within one locality.');
  const origin = point(home),
    destination = point(placeById(args.destinationId));
  if (origin.lat === destination.lat && origin.lon === destination.lon)
    throw Error('These locations share a map point. Enter distances manually.');
  return estimate({ ...args, origin, destination });
}

export function australianWorkspace(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS au_settings(id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)');
  const read = db.prepare('SELECT value FROM au_settings WHERE id=1');
  const write = db.prepare(
    'INSERT INTO au_settings VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
  );
  function status() {
    const row = read.get();
    const settings = row ? (JSON.parse(String(row.value)) as Settings) : null;
    const place =
      settings?.placeId === 'manual'
        ? manualPlace(settings.manual, settings.timezone)
        : settings
          ? placeById(settings.placeId)
          : null;
    return { settings: settings ?? {}, place: place ?? null, timezones };
  }
  function area(): Area | null {
    const { settings, place } = status();
    if (!place || place.postalOnly || !('radiusKm' in settings) || typeof settings.radiusKm !== 'number')
      return null;
    const { name, state, postcode } = place;
    return { name, state, postcode, radiusKm: settings.radiusKm };
  }
  async function command(args: Record<string, unknown>) {
    switch (args.action) {
      case 'status':
        return status();
      case 'places':
        return typeof args.query === 'string' ? searchPlaces(args.query) : [];
      case 'save':
        write.run(JSON.stringify(validate(args.settings)));
        return status();
      case 'estimate':
        return estimateDeal(args, status().place);
      default:
        throw Error('Unknown Australian preferences action.');
    }
  }
  return { command, area, status };
}
