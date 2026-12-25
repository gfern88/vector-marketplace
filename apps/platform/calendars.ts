import { booking, bookingDDL } from './bookings.ts';
import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

type Provider = 'google' | 'microsoft';
type User = { id: string; role: string };
type Sealer = (owner: string, plain: string) => string;
type Opener = (owner: string, cipher: string) => string;
const providers: Provider[] = ['google', 'microsoft'];
const safe = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const cfg = (p: Provider) =>
  p === 'google'
    ? {
        client: process.env.GOOGLE_CLIENT_ID,
        secret: process.env.GOOGLE_CLIENT_SECRET,
        auth: 'https://accounts.google.com/o/oauth2/v2/auth',
        token: 'https://oauth2.googleapis.com/token',
        scope: 'https://www.googleapis.com/auth/calendar.freebusy',
      }
    : {
        client: process.env.MICROSOFT_CLIENT_ID,
        secret: process.env.MICROSOFT_CLIENT_SECRET,
        auth: `https://login.microsoftonline.com/${process.env.MICROSOFT_TENANT_ID || 'common'}/oauth2/v2.0/authorize`,
        token: `https://login.microsoftonline.com/${process.env.MICROSOFT_TENANT_ID || 'common'}/oauth2/v2.0/token`,
        scope: 'Calendars.ReadBasic offline_access',
      };
const callbackUrl = (origin: string, p: Provider) => `${origin}/account/${p}.html`;
async function fetchJson(url: string, init?: RequestInit) {
  const r = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('Calendar provider request failed');
  return r.json() as Promise<Record<string, unknown>>;
}

function instant(value: unknown) {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value)))
    throw Error('Expected an instant');
  return Date.parse(value);
}
function credentials(p: Provider) {
  const c = cfg(p);
  if (!c.client || !c.secret) throw Error('Provider not configured');
  return { client_id: c.client, client_secret: c.secret };
}
const writeScope = (p: Provider) =>
  p === 'google' ? 'https://www.googleapis.com/auth/calendar.events' : 'Calendars.ReadWrite';
const grant = (p: Provider, write: boolean) =>
  write
    ? p === 'google'
      ? cfg(p).scope + ' ' + writeScope(p)
      : writeScope(p) + ' offline_access'
    : cfg(p).scope;
async function exchange(p: Provider, fields: Record<string, string>, write = false) {
  const c = cfg(p);
  const body = new URLSearchParams({ ...credentials(p), ...fields });
  if (p === 'microsoft') body.set('scope', grant(p, write));
  const data = await fetchJson(c.token, { method: 'POST', body });
  if (
    write &&
    typeof data.scope === 'string' &&
    !data.scope.toLowerCase().split(' ').includes(writeScope(p).toLowerCase())
  )
    throw Error('Write permission not granted');
  const expires = Number(data.expires_in);
  if (
    typeof data.access_token !== 'string' ||
    !data.access_token ||
    !Number.isFinite(expires) ||
    expires <= 0
  )
    throw Error('Invalid token response');
  return {
    write,
    access: data.access_token,
    refresh: typeof data.refresh_token === 'string' ? data.refresh_token : fields.refresh_token,
    expires: Date.now() + expires * 1000,
  };
}
async function free(p: Provider, token: string, start: string, end: string) {
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  if (p === 'google') {
    const data = await fetchJson('https://www.googleapis.com/calendar/v3/freeBusy', {
      method: 'POST',
      headers,
      body: JSON.stringify({ timeMin: start, timeMax: end, items: [{ id: 'primary' }] }),
    });
    const cal = safe(data.calendars) && data.calendars.primary;
    if (!safe(cal) || cal.errors || !Array.isArray(cal.busy)) throw Error('Availability uncertain');
    return cal.busy.length === 0;
  }
  const url = new URL('https://graph.microsoft.com/v1.0/me/calendarView');
  url.search = new URLSearchParams({
    startDateTime: start,
    endDateTime: end,
    $select: 'showAs,isCancelled',
  }).toString();
  const data = await fetchJson(url.href, { method: 'GET', headers });
  if (!Array.isArray(data.value) || data['@odata.nextLink']) throw Error('Incomplete calendar');
  return data.value.every((v) => safe(v) && (v.isCancelled === true || v.showAs === 'free'));
}
export function calendars(pool: Pool, seal: Sealer, open: Opener, origin: string) {
  let schema: Promise<void> | undefined;
  return async (user: User, args: Record<string, unknown>) => {
    if (user.role !== 'user') throw Error('Member required');
    await (schema ??= pool
      .query(
        `CREATE TABLE IF NOT EXISTS calendar_connections (
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 provider text NOT NULL CHECK(provider IN ('google','microsoft')),
 tokens text, state_hash text, verifier text, state_expires timestamptz,
 generation uuid NOT NULL DEFAULT gen_random_uuid(), PRIMARY KEY(user_id,provider)); ${bookingDDL}`,
      )
      .then(() => {})
      .catch((e) => {
        schema = undefined;
        throw e;
      }));
    const scope = (p: Provider) => 'calendar:' + user.id + ':' + p;
    if (args.action === 'status') {
      const r = await pool.query(
        'SELECT provider,write_enabled FROM calendar_connections WHERE user_id=$1 AND tokens IS NOT NULL',
        [user.id],
      );
      return {
        providers: providers.map((provider) => ({
          provider,
          configured: !!cfg(provider).client && !!cfg(provider).secret,
          writeEnabled: r.rows.some((row) => row.provider === provider && row.write_enabled),
          connected: r.rows.some((row) => row.provider === provider),
        })),
      };
    }

    async function accessFor(p: Provider, row: { generation: string; tokens: string }) {
      const data = JSON.parse(open(scope(p), row.tokens));
      if (!data.access || !Number.isFinite(data.expires)) throw Error('Calendar unavailable');
      let access = data.access;
      if (data.expires <= Date.now() + 60000) {
        if (!data.refresh) throw Error('Reconnect calendar');
        const next = await exchange(
          p,
          { grant_type: 'refresh_token', refresh_token: data.refresh },
          data.write === true,
        );
        const updated = await pool.query(
          'UPDATE calendar_connections SET tokens=$3 WHERE user_id=$1 AND provider=$2 AND generation=$4 AND tokens=$5',
          [user.id, p, seal(scope(p), JSON.stringify(next)), row.generation, row.tokens],
        );
        if (!updated.rowCount) throw Error('Connection changed');
        access = next.access;
      }

      return access as string;
    }
    async function availability(args: Record<string, unknown>) {
      const start = instant(args.start),
        end = instant(args.end);
      const minutes = (value: unknown) => {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1440)
          throw Error('Invalid travel time');
        return value * 60000;
      };
      if (start >= end || end - start > 7 * 86400000) throw Error('Invalid appointment duration');
      const from = new Date(start - minutes(args.travelBeforeMinutes ?? 0)).toISOString(),
        to = new Date(end + minutes(args.travelAfterMinutes ?? 0)).toISOString();
      const rows = await pool.query(
        'SELECT provider,tokens,generation FROM calendar_connections WHERE user_id=$1 AND tokens IS NOT NULL ORDER BY provider',
        [user.id],
      );
      const results = [];
      for (const row of rows.rows) {
        const p = row.provider as Provider;
        const access = await accessFor(p, row);
        results.push({ provider: p, available: await free(p, access, from, to) });
      }
      const check = await pool.query(
        'SELECT generation FROM calendar_connections WHERE user_id=$1 AND tokens IS NOT NULL ORDER BY provider',
        [user.id],
      );
      if (
        check.rowCount !== rows.rowCount ||
        check.rows.some((v, i) => v.generation !== rows.rows[i].generation)
      )
        throw Error('Connection changed');
      const conflicts = await pool.query(
        "SELECT 1 FROM pickup_bookings WHERE user_id=$1 AND status!='cancelled' AND from_at<$3 AND to_at>$2 LIMIT 1",
        [user.id, from, to],
      );
      return {
        available: !conflicts.rowCount && results.length > 0 && results.every((x) => x.available),
        providers: results,
      };
    }
    if (args.action === 'availability') return availability(args);
    if (typeof args.action === 'string' && args.action.startsWith('booking_')) {
      return booking(
        pool,
        user.id,
        args,
        seal,
        open,
        async (slot) => (await availability(slot)).available,
        async (provider) => {
          const {
            rows: [row],
          } = await pool.query(
            'SELECT tokens,generation FROM calendar_connections WHERE user_id=$1 AND provider=$2 AND write_enabled AND tokens IS NOT NULL',
            [user.id, provider],
          );
          if (!row) throw Error('Write access required');
          return { access: await accessFor(provider, row), generation: row.generation };
        },
      );
    }
    const p = args.provider as Provider;
    if (!providers.includes(p)) throw Error('Invalid calendar');
    if (args.action === 'disconnect') {
      await pool.query('DELETE FROM calendar_connections WHERE user_id=$1 AND provider=$2', [user.id, p]);
      return { provider: p, connected: false };
    }
    const c = cfg(p),
      redirect_uri = callbackUrl(origin, p);
    const hash = (s: string) => createHash('sha256').update(s).digest('base64url');
    const upgrade = args.action === 'calendar_booking_enable';
    if (upgrade && args.enabled === false) {
      await pool.query(
        'UPDATE calendar_connections SET write_enabled=false,pending_write=false,generation=gen_random_uuid(),state_hash=NULL,verifier=NULL,state_expires=NULL WHERE user_id=$1 AND provider=$2',
        [user.id, p],
      );
      return { provider: p, writeEnabled: false };
    }
    if (args.action === 'connect' || (upgrade && args.enabled === true)) {
      const state = randomBytes(32).toString('base64url'),
        verifier = randomBytes(48).toString('base64url');
      const url = new URL(c.auth);
      url.search = new URLSearchParams({
        client_id: credentials(p).client_id,
        redirect_uri,
        response_type: 'code',
        scope: grant(p, upgrade),
        state,
        code_challenge: hash(verifier),
        code_challenge_method: 'S256',
      }).toString();
      if (p === 'google') {
        url.searchParams.set('access_type', 'offline');
        url.searchParams.set('prompt', 'consent');
      }
      await pool.query(
        `INSERT INTO calendar_connections(user_id,provider,state_hash,verifier,state_expires,pending_write)
 VALUES ($1,$2,$3,$4,now()+interval '10 minutes',$5) ON CONFLICT(user_id,provider) DO UPDATE SET
 pending_write=EXCLUDED.pending_write,generation=gen_random_uuid(),state_hash=EXCLUDED.state_hash,verifier=EXCLUDED.verifier,state_expires=EXCLUDED.state_expires`,
        [user.id, p, hash(state), seal(scope(p) + ':pkce', verifier), upgrade],
      );
      return { provider: p, authorizationUrl: url.href, state };
    }
    if (args.action === 'callback') {
      const { code, state } = args;
      if (typeof code !== 'string' || !code || code.length > 8192 || typeof state !== 'string' || !state)
        throw Error('Invalid callback');
      const {
        rows: [pending],
      } = await pool.query(
        `UPDATE calendar_connections SET state_hash=NULL,state_expires=NULL WHERE user_id=$1 AND provider=$2 AND state_hash=$3 AND state_expires>now() RETURNING verifier,generation,pending_write`,
        [user.id, p, hash(state)],
      );
      if (!pending) throw Error('Invalid state');
      const tokens = await exchange(
        p,
        {
          grant_type: 'authorization_code',
          code,
          redirect_uri,
          code_verifier: open(scope(p) + ':pkce', pending.verifier),
        },
        pending.pending_write,
      );
      const result = await pool.query(
        'UPDATE calendar_connections SET tokens=$3,write_enabled=pending_write,pending_write=false,verifier=NULL,generation=gen_random_uuid() WHERE user_id=$1 AND provider=$2 AND generation=$4',
        [user.id, p, seal(scope(p), JSON.stringify(tokens)), pending.generation],
      );
      if (!result.rowCount) throw Error('Connection changed');
      return { provider: p, connected: true };
    }
    throw Error('Invalid action');
  };
}
