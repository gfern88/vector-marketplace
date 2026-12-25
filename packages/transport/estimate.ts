import {
  calculateTransport,
  dealValue,
  purchaseCeiling,
  type TransportProfile,
  type DeliveryProfile,
  type PickupProfile,
} from './index.ts';

export type EstimateResult = {
  tripCents: number | null;
  shareCents: number | null;
  profitCents: number | null;
  roi: number | null;
  ceilingCents: number | null;
  outboundMetres: number | null;
  returnMetres: number | null;
  source: 'manual' | 'osrm' | 'delivery' | 'unavailable';
  allocations: (number | null)[];
};

type Point = { lat: number; lon: number };
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function integer(value: unknown, name: string, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  return value;
}

function nullableInteger(value: unknown, name: string): number | null {
  return value == null ? null : integer(value, name);
}

function point(value: unknown): Point {
  if (!record(value) || Object.keys(value).some((key) => !['lat', 'lon'].includes(key))) {
    throw new TypeError('Invalid coordinates');
  }
  const { lat, lon } = value;
  if (
    typeof lat !== 'number' ||
    !Number.isFinite(lat) ||
    Math.abs(lat) > 90 ||
    typeof lon !== 'number' ||
    !Number.isFinite(lon) ||
    Math.abs(lon) > 180
  ) {
    throw new TypeError('Invalid coordinates');
  }
  return { lat, lon };
}

function costVersions(value: unknown): Record<string, number | null> {
  if (!record(value) || Object.keys(value).some((key) => !['estimate', 'quote', 'actual'].includes(key))) {
    throw new TypeError('Invalid recorded costs');
  }
  return Object.fromEntries(Object.entries(value).map(([key, cents]) => [key, nullableInteger(cents, key)]));
}

export function validateProfile(value: unknown): TransportProfile {
  if (!record(value)) throw new TypeError('Invalid transport profile');
  if (value.method === 'delivery') {
    if (Object.keys(value).some((key) => !['method', 'fee', 'handover'].includes(key)))
      throw new TypeError('Invalid delivery profile');
    const fee = costVersions(value.fee);
    let handover: DeliveryProfile['handover'];
    if (value.handover !== undefined) {
      if (
        !record(value.handover) ||
        typeof value.handover.enabled !== 'boolean' ||
        Object.keys(value.handover).some((key) => !['enabled', 'minutes', 'centsPerHour'].includes(key))
      )
        throw new TypeError('Invalid delivery handover');
      handover = {
        enabled: value.handover.enabled,
        minutes: nullableInteger(value.handover.minutes, 'minutes'),
        centsPerHour: nullableInteger(value.handover.centsPerHour, 'hourly rate'),
      };
    }
    return { method: 'delivery', fee, ...(handover ? { handover } : {}) };
  }
  if (
    typeof value.method !== 'string' ||
    !['petrol', 'diesel', 'ev-home', 'ev-public'].includes(value.method)
  )
    throw new TypeError('Invalid pickup method');
  const allowed = [
    'method',
    'outboundMetres',
    'returnMetres',
    'energyMilliUnitsPer100Km',
    'energyCentsPerUnit',
    'wear',
    'time',
    'parking',
    'tolls',
    'recorded',
  ];
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new TypeError('Invalid pickup profile');
  const component = (input: unknown, name: string, fields: string[]) => {
    if (input === undefined) return undefined;
    if (
      !record(input) ||
      typeof input.enabled !== 'boolean' ||
      Object.keys(input).some((key) => !['enabled', ...fields].includes(key))
    )
      throw new TypeError(`Invalid ${name}`);
    return {
      ...input,
      ...(fields.includes('cents') ? { cents: nullableInteger(input.cents, name) } : {}),
      ...(fields.includes('minutes')
        ? {
            minutes: nullableInteger(input.minutes, 'minutes'),
            centsPerHour: nullableInteger(input.centsPerHour, 'hourly rate'),
          }
        : {}),
      ...(fields.includes('centsPerKm')
        ? { centsPerKm: nullableInteger(input.centsPerKm, 'wear rate') }
        : {}),
    };
  };
  const profile = {
    method: value.method as 'petrol' | 'diesel' | 'ev-home' | 'ev-public',
    outboundMetres: nullableInteger(value.outboundMetres, 'outbound distance'),
    returnMetres: nullableInteger(value.returnMetres, 'return distance'),
    energyMilliUnitsPer100Km: nullableInteger(value.energyMilliUnitsPer100Km, 'energy consumption'),
    energyCentsPerUnit: nullableInteger(value.energyCentsPerUnit, 'energy rate'),
    wear: component(value.wear, 'wear', ['centsPerKm']) as PickupProfile['wear'],
    time: component(value.time, 'time', ['minutes', 'centsPerHour']) as PickupProfile['time'],
    parking: component(value.parking, 'parking', ['cents']) as PickupProfile['parking'],
    tolls: component(value.tolls, 'tolls', ['cents']) as PickupProfile['tolls'],
    recorded: value.recorded === undefined ? undefined : costVersions(value.recorded),
  };
  return profile;
}

async function route(base: URL, from: Point, to: Point): Promise<number> {
  const url = new URL(`/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}`, base);
  url.searchParams.set('overview', 'false');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('OSRM request failed');
  const body: unknown = await response.json();
  if (!record(body) || body.code !== 'Ok' || !Array.isArray(body.routes) || !record(body.routes[0]))
    throw new Error('Invalid OSRM response');
  const distance = body.routes[0].distance;
  if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0.5 || distance > 20_000_000)
    throw new Error('Invalid route distance');
  return Math.round(distance);
}

export async function estimate(args: unknown): Promise<EstimateResult> {
  if (!record(args)) throw new TypeError('Invalid estimate');
  const resaleCents = integer(args.resaleCents, 'resale');
  const purchaseCents = integer(args.purchaseCents, 'purchase');
  const otherCents = integer(args.otherCents, 'other costs');
  const minProfitCents = integer(args.minProfitCents, 'minimum profit');
  const minRoiBps = integer(args.minRoiBps, 'minimum ROI', 1_000_000);
  const maxOfferCents = integer(args.maxOfferCents, 'maximum offer');
  const itemCount = integer(args.itemCount, 'item count', 100);
  if (itemCount < 1) throw new RangeError('Item count must be between 1 and 100');
  const profile = validateProfile(args.profile);
  const hasOrigin = args.origin !== undefined;
  const hasDestination = args.destination !== undefined;
  if (hasOrigin !== hasDestination) throw new TypeError('Both coordinates are required');
  let outboundMetres: number | null = null;
  let returnMetres: number | null = null;
  let tripCents: number | null = null;
  let source: EstimateResult['source'] = 'unavailable';
  if (profile.method === 'delivery') {
    tripCents = calculateTransport(profile)?.cents ?? null;
    source = tripCents === null ? 'unavailable' : 'delivery';
  } else if (hasOrigin && hasDestination) {
    const origin = point(args.origin);
    const destination = point(args.destination);
    try {
      const configured = process.env.VECTOR_OSRM_URL;
      if (!configured) throw new Error('OSRM is not configured');
      const base = new URL(configured);
      if (
        !['http:', 'https:'].includes(base.protocol) ||
        base.username ||
        base.password ||
        base.search ||
        base.hash
      )
        throw new Error('Invalid OSRM configuration');
      [outboundMetres, returnMetres] = await Promise.all([
        route(base, origin, destination),
        route(base, destination, origin),
      ]);
      tripCents =
        calculateTransport({ ...profile, outboundMetres, returnMetres, recorded: undefined })?.cents ?? null;
      source = tripCents === null ? 'unavailable' : 'osrm';
    } catch {
      outboundMetres = null;
      returnMetres = null;
      tripCents = null;
      source = 'unavailable';
    }
  } else {
    tripCents = calculateTransport(profile)?.cents ?? null;
    outboundMetres = profile.outboundMetres;
    returnMetres = profile.returnMetres;
    source = tripCents === null ? 'unavailable' : 'manual';
  }
  const allocations =
    tripCents === null
      ? Array<number | null>(itemCount).fill(null)
      : Array.from(
          { length: itemCount },
          (_, index) => Math.floor(tripCents! / itemCount) + (index < tripCents! % itemCount ? 1 : 0),
        );
  const shareCents = allocations[0];
  const deal = dealValue(resaleCents, purchaseCents, otherCents, shareCents);
  return {
    tripCents,
    shareCents,
    profitCents: deal.profitCents,
    roi: deal.roi,
    ceilingCents: purchaseCeiling(
      resaleCents,
      otherCents,
      shareCents,
      minProfitCents,
      minRoiBps,
      maxOfferCents,
    ),
    outboundMetres,
    returnMetres,
    source,
    allocations,
  };
}
