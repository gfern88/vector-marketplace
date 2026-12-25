import type { Pool } from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import { inTransaction } from './db.ts';
import { writeEvent, type EventProvider } from './event-provider.ts';

export const bookingDDL = `
ALTER TABLE calendar_connections ADD COLUMN IF NOT EXISTS write_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE calendar_connections ADD COLUMN IF NOT EXISTS pending_write boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS pickup_bookings(
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 id uuid NOT NULL, provider text NOT NULL, remote_id text,
 status text NOT NULL, details text NOT NULL, from_at timestamptz NOT NULL,to_at timestamptz NOT NULL,
 PRIMARY KEY(user_id,id)
);
CREATE TABLE IF NOT EXISTS pickup_operations(
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, operation_id text NOT NULL,
 booking_id uuid NOT NULL, fingerprint text NOT NULL,
 PRIMARY KEY(user_id,operation_id)
);`;
type Slot = {
  start: string;
  end: string;
  location: string;
  agreedPriceCents: number;
  travelBeforeMinutes: number;
  travelAfterMinutes: number;
  reminderMinutes: number;
  reference: string;
  confirmedAt: string;
};
const uuid = (x: unknown): x is string =>
  typeof x === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x);
function integer(v: unknown, max = 1440) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > max) throw Error('Invalid amount');
  return v;
}
function text(v: unknown, max: number) {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw Error('Required field');
  return v.trim();
}
function iso(v: unknown) {
  if (typeof v !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(v)) throw Error('Time zone required');
  return new Date(v).toISOString();
}
export async function booking(
  pool: Pool,
  owner: string,
  args: Record<string, unknown>,
  seal: (key: string, s: string) => string,
  open: (key: string, s: string) => string,
  check: (slot: Slot) => Promise<boolean>,
  authorize: (p: EventProvider) => Promise<{ access: string; generation: string }>,
) {
  const read = async (id: string) =>
    (await pool.query('SELECT * FROM pickup_bookings WHERE user_id=$1 AND id=$2', [owner, id])).rows[0];
  const decode = (row: any): Slot => JSON.parse(open('booking:' + owner + ':' + row.id, row.details));
  const view = (row: any) => {
    const { reference, confirmedAt, ...info } = decode(row);
    return { ...info, bookingId: row.id, provider: row.provider, status: row.status };
  };
  if (args.action === 'booking_list') {
    const r = await pool.query(
      'SELECT * FROM pickup_bookings WHERE user_id=$1 ORDER BY from_at DESC LIMIT 100',
      [owner],
    );
    return { bookings: r.rows.map(view) };
  }
  const create = args.action === 'booking_create',
    cancel = args.action === 'booking_cancel';
  if (!create && !cancel && args.action !== 'booking_reschedule') throw Error('Unknown booking action');
  const evidence = args.evidence as Record<string, unknown>;
  if (evidence?.kind !== 'user-confirmed') throw Error('Confirmation required');
  const confirmedAt = iso(evidence.confirmedAt);
  if (Math.abs(Date.now() - Date.parse(confirmedAt)) > 300000) throw Error('Confirm again');
  const id = create ? randomUUID() : args.bookingId;
  if (!uuid(id)) throw Error('Invalid booking');
  const previous = create ? null : await read(id);
  if (!create && !previous) throw Error('Unknown booking');
  const provider: EventProvider = previous?.provider ?? args.provider;
  if (!['google', 'microsoft'].includes(provider) || (args.provider && args.provider !== provider))
    throw Error('Invalid provider');
  const slot: Slot = cancel
    ? decode(previous)
    : {
        start: iso(args.start),
        end: iso(args.end),
        location: text(args.location, 300),
        reference: text(evidence.reference, 180),
        confirmedAt,
        agreedPriceCents: integer(args.agreedPriceCents, 1000000000),
        travelBeforeMinutes: integer(args.travelBeforeMinutes),
        travelAfterMinutes: integer(args.travelAfterMinutes),
        reminderMinutes: integer(args.reminderMinutes, 40320),
      };
  const from = new Date(Date.parse(slot.start) - slot.travelBeforeMinutes * 60000).toISOString();
  const to = new Date(Date.parse(slot.end) + slot.travelAfterMinutes * 60000).toISOString();
  const key = cancel ? 'cancel:' + id : args.idempotencyKey;
  if (!cancel && !uuid(key)) throw Error('Missing operation ID');
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([args.action, provider, create ? null : id, { ...slot, confirmedAt: null }]))
    .digest('hex');
  const existing = await pool.query('SELECT * FROM pickup_operations WHERE user_id=$1 AND operation_id=$2', [
    owner,
    key,
  ]);
  if (existing.rowCount) {
    if (existing.rows[0].fingerprint !== fingerprint) throw Error('Changed operation');
    return view(await read(existing.rows[0].booking_id));
  }
  if (previous && (previous.status !== 'confirmed' || !previous.remote_id))
    throw Error('Not a confirmed booking');
  const auth = await authorize(provider);
  if (!cancel) {
    if (slot.start >= slot.end || Date.parse(slot.start) <= Date.now())
      throw Error('Invalid pickup interval');
    if (!(await check(slot))) throw Error('Calendar conflict or unavailable');
  }
  // Commit the claim before provider I/O. An uncertain write is never automatically repeated.
  await inTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,6))', [owner]);
    const active = await client.query(
      `SELECT 1 FROM calendar_connections c JOIN users u ON u.id=c.user_id
 WHERE c.user_id=$1 AND c.provider=$2 AND c.write_enabled AND c.generation=$3 AND u.status='active' FOR SHARE`,
      [owner, provider, auth.generation],
    );
    if (!active.rowCount) throw Error('Write access revoked');
    const prior = await client.query(
      "SELECT id FROM pickup_bookings WHERE user_id=$1 AND status!='cancelled' AND from_at<$3 AND to_at>$2",
      [owner, from, to],
    );
    if (!cancel && prior.rowCount) throw Error('Overlapping or uncertain pickup');
    await client.query('INSERT INTO pickup_operations VALUES($1,$2,$3,$4)', [owner, key, id, fingerprint]);
    const details = seal('booking:' + owner + ':' + id, JSON.stringify(slot));
    if (create)
      await client.query(
        "INSERT INTO pickup_bookings(user_id,id,provider,status,details,from_at,to_at) VALUES($1,$2,$3,'review',$4,$5,$6)",
        [owner, id, provider, details, from, to],
      );
    else {
      const changed = await client.query(
        "UPDATE pickup_bookings SET status='review',details=$3,from_at=$4,to_at=$5 WHERE user_id=$1 AND id=$2 AND status='confirmed' AND details=$6",
        [owner, id, details, from, to, previous.details],
      );
      if (!changed.rowCount) throw Error('Booking changed');
    }
  });
  const permission = await pool.query(
    `SELECT 1 FROM calendar_connections c JOIN users u ON u.id=c.user_id
 WHERE c.user_id=$1 AND c.provider=$2 AND c.write_enabled AND c.generation=$3 AND u.status='active'`,
    [owner, provider, auth.generation],
  );
  if (!permission.rowCount) throw Error('Write access revoked');
  let remote: string;
  try {
    remote = await writeEvent(provider, auth.access, create ? 'create' : cancel ? 'cancel' : 'update', {
      id,
      remoteId: previous?.remote_id,
      start: from,
      end: to,
      location: slot.location,
      reminderMinutes: slot.reminderMinutes,
    });
  } catch {
    // The remote service may have accepted the request before a timeout.
    return view(await read(id));
  }
  await pool.query('UPDATE pickup_bookings SET remote_id=$3,status=$4 WHERE user_id=$1 AND id=$2', [
    owner,
    id,
    remote,
    cancel ? 'cancelled' : 'confirmed',
  ]);
  return view(await read(id));
}
