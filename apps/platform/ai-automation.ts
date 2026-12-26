import { reviewPhotos } from './ai-media.ts';
import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './db.ts';

export type Choice = { provider: 'openai' | 'anthropic'; source: 'personal' | 'shared' };
type User = { id: string; role: string };
type Policy = {
  enabled: boolean;
  fallbackEnabled: boolean;
  primary: Choice | null;
  backup: Choice | null;
  dailyCapCents: number;
};
type Outcome = {
  status: 'completed' | 'paused' | 'failed' | 'running';
  reason?: string;
  text?: string;
  provider?: Choice['provider'];
  source?: Choice['source'];
  fallbackUsed?: boolean;
};
type Connected = {
  model: string;
  base_url: string;
  protocol: string;
  ciphertext: string;
  daily_cap: number;
  max_request_cost_cents: number | null;
};
type ProviderResult = { text: string } | { reason: 'quota' | 'provider_error' };
const defaultPolicy: Policy = {
  enabled: false,
  fallbackEnabled: false,
  primary: null,
  backup: null,
  dailyCapCents: 0,
};
export const utcDay = "(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date";

export const automationSchema = `
  ALTER TABLE api_ai_connections ADD COLUMN IF NOT EXISTS max_request_cost_cents integer;
  CREATE TABLE IF NOT EXISTS api_ai_automation_policy (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, policy jsonb NOT NULL
  );
  CREATE TABLE IF NOT EXISTS api_ai_shared_cap (singleton boolean PRIMARY KEY CHECK(singleton), cents integer NOT NULL);
  CREATE TABLE IF NOT EXISTS api_ai_spend (
    owner text NOT NULL, day date NOT NULL, cents integer NOT NULL, PRIMARY KEY(owner,day)
  );
  CREATE TABLE IF NOT EXISTS api_ai_operations (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_id text NOT NULL, prompt_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), result jsonb,
    PRIMARY KEY(user_id,request_id)
  );
  CREATE TABLE IF NOT EXISTS api_ai_activity (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_id text NOT NULL, provider text, source text, event text NOT NULL, cents integer,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS api_ai_activity_user ON api_ai_activity(user_id,id DESC);
`;

export function validCents(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000;
}

function choice(value: unknown): Choice | null {
  if (value === null || value === undefined) return null;
  if (
    typeof value === 'object' &&
    'provider' in value &&
    'source' in value &&
    (value.provider === 'openai' || value.provider === 'anthropic') &&
    (value.source === 'personal' || value.source === 'shared')
  ) {
    return { provider: value.provider, source: value.source };
  }
  throw new Error('Choose a valid API provider and billing source.');
}

async function sharedCap(db: Pool | PoolClient): Promise<number | null> {
  return (await db.query('SELECT cents FROM api_ai_shared_cap WHERE singleton')).rows[0]?.cents ?? null;
}

async function reserveSpend(client: PoolClient, owner: string, cost: number, cap: number): Promise<boolean> {
  if (cost > cap) return false;
  return Boolean(
    (
      await client.query(
        `
    INSERT INTO api_ai_spend(owner, day, cents) VALUES ($1,${utcDay},$2)
    ON CONFLICT(owner,day) DO UPDATE SET cents=api_ai_spend.cents+EXCLUDED.cents
    WHERE api_ai_spend.cents <= $3-EXCLUDED.cents
  `,
        [owner, cost, cap],
      )
    ).rowCount,
  );
}

// Serialize the short reservation/configuration transactions across API processes.
export async function lockAiBudget(client: PoolClient) {
  await client.query('SELECT pg_advisory_xact_lock(20261224, 6)');
}

export async function reserveManualShared(client: PoolClient, cost: number | null) {
  const cap = await sharedCap(client);
  if (cap === null) return;
  if (cost === null || !(await reserveSpend(client, 'shared', cost, cap))) {
    throw new Error('The shared AI request exceeds the daily cap or has no configured cost bound.');
  }
}

export async function reserveRequestCount(
  client: PoolClient,
  user: string,
  owner: string,
  provider: Choice['provider'],
  cap: number,
) {
  const reservation = await client.query(
    `
    INSERT INTO api_ai_daily(owner,provider,day,used) VALUES($1,$2,${utcDay},1)
    ON CONFLICT(owner,provider,day) DO UPDATE SET used=api_ai_daily.used+1
    WHERE api_ai_daily.used < $3
  `,
    [owner, provider, cap],
  );
  if (!reservation.rowCount) return false;
  await client.query(
    `
    INSERT INTO api_ai_workspace_daily(user_id,owner,provider,day,used) VALUES($1,$2,$3,${utcDay},1)
    ON CONFLICT(user_id,owner,provider,day) DO UPDATE SET used=api_ai_workspace_daily.used+1
  `,
    [user, owner, provider],
  );
  return true;
}

class Blocked extends Error {}

export function aiAutomation(
  pool: Pool,
  dispatch: (
    choice: Choice,
    owner: string,
    connected: Connected,
    prompt: string,
    photos: string[],
  ) => Promise<ProviderResult>,
) {
  async function policy(db: Pool | PoolClient, id: string): Promise<Policy> {
    return (
      (await db.query('SELECT policy FROM api_ai_automation_policy WHERE user_id=$1', [id])).rows[0]
        ?.policy ?? defaultPolicy
    );
  }

  async function activity(
    db: Pool | PoolClient,
    id: string,
    requestId: string,
    event: string,
    selected?: Choice,
    cents?: number,
  ) {
    await db.query(
      `
      INSERT INTO api_ai_activity(user_id,request_id,provider,source,event,cents) VALUES($1,$2,$3,$4,$5,$6)
    `,
      [id, requestId, selected?.provider, selected?.source, event, cents],
    );
  }

  async function attempt(
    user: User,
    requestId: string,
    prompt: string,
    photos: string[],
    backup: boolean,
    blockedChoice?: Choice,
  ) {
    let selected: Choice | undefined;
    let reservation: { owner: string; connection: Connected; selected: Choice };
    try {
      reservation = await inTransaction(pool, async (client) => {
        await lockAiBudget(client);
        const {
          rows: [account],
        } = await client.query('SELECT status FROM users WHERE id=$1', [user.id]);
        const config = await policy(client, user.id);
        selected = (backup ? config.backup : config.primary) ?? undefined;
        if (
          account?.status !== 'active' ||
          !config.enabled ||
          !selected ||
          (backup &&
            (!config.fallbackEnabled ||
              (selected.provider === blockedChoice?.provider && selected.source === blockedChoice?.source)))
        ) {
          throw new Blocked(backup ? 'fallback_disabled' : 'automation_disabled');
        }
        const owner = selected.source === 'shared' ? 'shared' : user.id;
        const {
          rows: [connection],
        } = await client.query<Connected>(
          `
          SELECT model,base_url,protocol,ciphertext,daily_cap,max_request_cost_cents FROM api_ai_connections
          WHERE owner=$1 AND provider=$2 FOR UPDATE
        `,
          [owner, selected.provider],
        );
        if (!connection) throw new Blocked('connection_missing');
        const cost = connection.max_request_cost_cents;
        if (!validCents(cost) || !cost) throw new Blocked('cost_unknown');
        if (!(await reserveSpend(client, user.id, cost, config.dailyCapCents)))
          throw new Blocked('workspace_spend_cap');
        if (selected.source === 'shared') {
          const cap = await sharedCap(client);
          if (cap === null || !(await reserveSpend(client, 'shared', cost, cap)))
            throw new Blocked('shared_spend_cap');
        }
        if (!(await reserveRequestCount(client, user.id, owner, selected.provider, connection.daily_cap))) {
          throw new Blocked('quota');
        }
        await activity(
          client,
          user.id,
          requestId,
          backup ? 'fallback_reserved' : 'primary_reserved',
          selected,
          cost,
        );
        return { owner, connection, selected };
      });
    } catch (error) {
      if (!(error instanceof Blocked)) throw error;
      return { selected, reason: error.message, dispatched: false };
    }

    const result = await dispatch(
      reservation.selected,
      reservation.owner,
      reservation.connection,
      prompt,
      photos,
    ).catch(() => ({ reason: 'provider_error' as const }));
    return { ...result, selected: reservation.selected, dispatched: true };
  }

  async function automaticPrompt(user: User, args: Record<string, unknown>): Promise<Outcome> {
    const { requestId } = args;
    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
    if (
      typeof requestId !== 'string' ||
      !/^[a-zA-Z0-9._:-]{1,160}$/.test(requestId) ||
      !prompt ||
      Buffer.byteLength(prompt) > 16_000
    ) {
      throw new Error('A valid job ID and bounded prompt are required.');
    }
    const photos = reviewPhotos(args.photos);
    const hash = createHash('sha256')
      .update(photos.length ? JSON.stringify([prompt, photos]) : prompt)
      .digest('hex');
    const claim = await pool.query(
      `
      INSERT INTO api_ai_operations(user_id,request_id,prompt_hash) VALUES($1,$2,$3)
      ON CONFLICT DO NOTHING
    `,
      [user.id, requestId, hash],
    );
    if (!claim.rowCount) {
      const {
        rows: [saved],
      } = await pool.query(
        `
        SELECT prompt_hash,result,created_at < now()-interval '5 minutes' AS stale
        FROM api_ai_operations WHERE user_id=$1 AND request_id=$2
      `,
        [user.id, requestId],
      );
      if (saved?.prompt_hash !== hash)
        throw new Error('The job ID is already assigned to a different prompt.');
      return (
        saved.result ??
        (saved.stale ? { status: 'paused', reason: 'dispatch_uncertain' } : { status: 'running' })
      );
    }

    const primary = await attempt(user, requestId, prompt, photos, false);
    const currentPolicy = await policy(pool, user.id);
    const backup = currentPolicy.backup;
    const useFallback =
      'reason' in primary &&
      primary.reason === 'quota' &&
      currentPolicy.enabled &&
      currentPolicy.fallbackEnabled &&
      backup !== null &&
      (backup.provider !== primary.selected?.provider || backup.source !== primary.selected?.source);
    if (useFallback) await activity(pool, user.id, requestId, 'primary_quota', primary.selected);
    const result = useFallback
      ? await attempt(user, requestId, prompt, photos, true, primary.selected)
      : primary;
    const fallbackUsed = useFallback && result.dispatched;
    const outcome: Outcome =
      'text' in result
        ? { status: 'completed', text: result.text, ...result.selected, fallbackUsed }
        : {
            status: result.reason === 'provider_error' ? 'failed' : 'paused',
            reason: result.reason,
            ...result.selected,
            fallbackUsed,
          };
    await inTransaction(pool, async (client) => {
      await activity(client, user.id, requestId, outcome.reason ?? 'completed', result.selected);
      await client.query('UPDATE api_ai_operations SET result=$3 WHERE user_id=$1 AND request_id=$2', [
        user.id,
        requestId,
        outcome,
      ]);
    });
    return outcome;
  }

  return async (user: User, args: Record<string, unknown>) => {
    switch (args.action) {
      case 'automaticPrompt':
        return automaticPrompt(user, args);
      case 'automationStatus': {
        const {
          rows: [spend],
        } = await pool.query(
          `SELECT COALESCE(MAX(cents) FILTER (WHERE owner=$1), 0) AS personal,
                  COALESCE(MAX(cents) FILTER (WHERE owner='shared'), 0) AS shared,
                  ((${utcDay} + 1)::timestamp AT TIME ZONE 'UTC') AS reset
             FROM api_ai_spend WHERE owner IN ($1,'shared') AND day=${utcDay}`,
          [user.id],
        );
        const events = await pool.query(
          `
          SELECT request_id AS "requestId", provider,source,event,cents,created_at AS "createdAt"
          FROM api_ai_activity WHERE user_id=$1 ORDER BY id DESC LIMIT 30
        `,
          [user.id],
        );
        return {
          ...(await policy(pool, user.id)),
          sharedDailyCapCents: await sharedCap(pool),
          reservedTodayCents: spend.personal,
          sharedReservedTodayCents: user.role === 'admin' ? spend.shared : null,
          nextResetAt: spend.reset,
          activity: events.rows,
        };
      }
      case 'saveSharedCap':
        if (user.role !== 'admin' || !validCents(args.dailyCapCents))
          throw new Error('A valid admin spending cap is required.');
        await inTransaction(pool, async (client) => {
          await lockAiBudget(client);
          await client.query(
            `
            INSERT INTO api_ai_shared_cap VALUES(true,$1)
            ON CONFLICT(singleton) DO UPDATE SET cents=EXCLUDED.cents
          `,
            [args.dailyCapCents],
          );
        });
        return { saved: true };
      case 'saveAutomation': {
        const { enabled, fallbackEnabled, dailyCapCents } = args;
        const primary = choice(args.primary);
        const backup = choice(args.backup);
        if (
          typeof enabled !== 'boolean' ||
          typeof fallbackEnabled !== 'boolean' ||
          !validCents(dailyCapCents) ||
          (enabled && (!primary || !dailyCapCents)) ||
          (fallbackEnabled &&
            (!primary ||
              !backup ||
              (primary.provider === backup.provider && primary.source === backup.source)))
        ) {
          throw new Error('Choose a primary provider, a spending cap and a different backup if enabled.');
        }
        await inTransaction(pool, async (client) => {
          await lockAiBudget(client);
          await client.query(
            `
            INSERT INTO api_ai_automation_policy VALUES($1,$2)
            ON CONFLICT(user_id) DO UPDATE SET policy=EXCLUDED.policy
          `,
            [user.id, { enabled, fallbackEnabled, dailyCapCents, primary, backup }],
          );
        });
        return { saved: true };
      }
      default:
        throw new Error('Unknown AI automation action.');
    }
  };
}
