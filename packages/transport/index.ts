/** Pure AUD transport and deal arithmetic. Money is integer cents throughout. */
export type Cents = number;
export type CostKind = 'estimate' | 'quote' | 'actual';
export type CostVersions = { estimate?: Cents | null; quote?: Cents | null; actual?: Cents | null };
export type Cost = { cents: Cents; kind: CostKind } | null;

// Energy use is milli-litres or milli-kWh per 100 km; distance is metres.
// Prices are cents per litre or kWh, so no binary floating-point money is used.
export type PickupProfile = {
  method: 'petrol' | 'diesel' | 'ev-home' | 'ev-public';
  outboundMetres: number | null;
  returnMetres: number | null;
  energyMilliUnitsPer100Km: number | null;
  energyCentsPerUnit: Cents | null;
  wear?: { enabled: boolean; centsPerKm: Cents | null };
  time?: { enabled: boolean; minutes: number | null; centsPerHour: Cents | null };
  parking?: { enabled: boolean; cents: Cents | null };
  tolls?: { enabled: boolean; cents: Cents | null };
  recorded?: CostVersions;
};
export type DeliveryProfile = {
  method: 'delivery';
  fee: CostVersions;
  handover?: { enabled: boolean; minutes: number | null; centsPerHour: Cents | null };
};
export type TransportProfile = PickupProfile | DeliveryProfile;

function integer(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative safe integer`);
}
function optional(value: number | null | undefined, name: string): boolean {
  if (value == null) return false;
  integer(value, name); return true;
}
function asNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Amount exceeds safe integer range');
  return Number(value);
}
function rounded(numerator: bigint, denominator: bigint): Cents {
  return asNumber((numerator + denominator / 2n) / denominator);
}
function sum(...values: number[]): Cents {
  return asNumber(values.reduce((total, value) => total + BigInt(value), 0n));
}
export function selectCost(costs: CostVersions): Cost {
  for (const kind of ['actual', 'quote', 'estimate'] as const) {
    const value = costs[kind];
    if (optional(value, kind)) return { cents: value as number, kind };
  }
  return null;
}
function durationCost(input?: { enabled: boolean; minutes: number | null; centsPerHour: Cents | null }): Cents | null {
  if (!input?.enabled) return 0;
  if (!optional(input.minutes, 'minutes') || !optional(input.centsPerHour, 'hourly rate')) return null;
  return rounded(BigInt(input.minutes!) * BigInt(input.centsPerHour!), 60n);
}

/** The selected profile alone determines costs. Unknown enabled components stay unknown. */
export function calculateTransport(profile: TransportProfile): Cost {
  if (profile.method === 'delivery') {
    const fee = selectCost(profile.fee), time = durationCost(profile.handover);
    return fee && time !== null ? { cents: sum(fee.cents, time), kind: profile.handover?.enabled ? 'estimate' : fee.kind } : null;
  }
  const recorded = selectCost(profile.recorded || {});
  if (recorded) return recorded;
  if (!optional(profile.outboundMetres, 'outbound distance') || !optional(profile.returnMetres, 'return distance') ||
      !optional(profile.energyMilliUnitsPer100Km, 'energy consumption') || !optional(profile.energyCentsPerUnit, 'energy rate')) return null;
  const distance = sum(profile.outboundMetres!, profile.returnMetres!);
  const energy = rounded(BigInt(distance) * BigInt(profile.energyMilliUnitsPer100Km!) * BigInt(profile.energyCentsPerUnit!), 100_000_000n);
  let wear = 0;
  if (profile.wear?.enabled) {
    if (!optional(profile.wear.centsPerKm, 'wear rate')) return null;
    wear = rounded(BigInt(distance) * BigInt(profile.wear.centsPerKm!), 1000n);
  }
  const time = durationCost(profile.time);
  if (time === null) return null;
  const extras: number[] = [];
  for (const [name, input] of [['parking', profile.parking], ['tolls', profile.tolls]] as const) {
    if (input?.enabled && !optional(input.cents, name)) return null;
    extras.push(input?.enabled ? input.cents! : 0);
  }
  return { cents: sum(energy, wear, time, ...extras), kind: 'estimate' };
}

/** IDs must identify individual items. Remainder cents go to ascending IDs. */
export function allocateTrip(cost: Cents | null, itemIds: readonly string[]): { allocations: Record<string, Cents | null>; unsuccessfulCents: Cents | null } {
  if (cost !== null) integer(cost, 'trip cost');
  if (itemIds.some(id => typeof id !== 'string' || !id || id === '__proto__' || id === 'constructor' || id === 'prototype') || new Set(itemIds).size !== itemIds.length) throw new Error('Item IDs must be unique, nonempty safe strings');
  const ids = [...itemIds].sort();
  const allocations: Record<string, Cents | null> = Object.create(null);
  if (!ids.length) return { allocations, unsuccessfulCents: cost };
  const base = cost === null ? null : Math.floor(cost / ids.length), remainder = cost === null ? 0 : cost % ids.length;
  ids.forEach((id, index) => { allocations[id] = base === null ? null : base + (index < remainder ? 1 : 0); });
  return { allocations, unsuccessfulCents: null };
}

/** ROI is profit / purchase price; return is null if any cost is unknown or purchase price is zero. */
export function dealValue(resale: Cents, purchase: Cents, nonTransport: Cents | null, transport: Cents | null): { profitCents: number | null; roi: number | null } {
  integer(resale, 'resale'); integer(purchase, 'purchase');
  if (!optional(nonTransport, 'non-transport cost') || !optional(transport, 'transport cost')) return { profitCents: null, roi: null };
  const profit = BigInt(resale) - BigInt(purchase) - BigInt(nonTransport!) - BigInt(transport!);
  if (profit > BigInt(Number.MAX_SAFE_INTEGER) || profit < -BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Profit exceeds safe integer range');
  return { profitCents: Number(profit), roi: purchase ? Number(profit) / purchase : null };
}

/** Basis points express the minimum ROI: 3000 means 30%. */
export function purchaseCeiling(resale: Cents, nonTransport: Cents | null, transport: Cents | null, minimumProfit: Cents, minRoiBasisPoints: number, maxOffer: Cents): Cents | null {
  integer(resale, 'resale'); integer(minimumProfit, 'minimum profit'); integer(minRoiBasisPoints, 'ROI'); integer(maxOffer, 'maximum offer');
  if (!optional(nonTransport, 'non-transport cost') || !optional(transport, 'transport cost')) return null;
  const net = BigInt(resale) - BigInt(nonTransport!) - BigInt(transport!);
  const profitLimit = net - BigInt(minimumProfit);
  const roiLimit = net > 0n ? net * 10000n / (10000n + BigInt(minRoiBasisPoints)) : 0n;
  const limit = [BigInt(maxOffer), profitLimit, roiLimit].reduce((a, b) => a < b ? a : b);
  return limit > 0n ? asNumber(limit) : 0;
}
