import { reviewPhotos, providerInput } from './ai-media.ts';
import {
  apiHeaders,
  endpoint,
  EndpointError,
  listModels,
  modelId,
  providerFetch,
  type Provider,
  type Endpoint,
} from './ai-endpoint.ts';
import type { Pool } from 'pg';
import { inTransaction } from './db.ts';
import {
  aiAutomation,
  automationSchema,
  lockAiBudget,
  reserveManualShared,
  reserveRequestCount,
  utcDay,
  validCents,
} from './ai-automation.ts';

type Source = 'personal' | 'shared';
type User = { id: string; role: string };
type Connection = Endpoint & {
  model: string;
  daily_cap: number;
  ciphertext: string;
  max_request_cost_cents: number | null;
};
type Transform = (owner: string, value: string) => string;

class ProviderQuota extends Error {}

function quotaError(provider: Provider, error: Record<string, unknown>) {
  if (provider === 'anthropic') {
    return error.type === 'rate_limit_error' && error.code !== 'schema_compilation_rate_limit_exceeded';
  }
  return (
    [
      'insufficient_quota',
      'rate_limit_exceeded',
      'credit_balance_exhausted',
      'api_key_spend_limit_exceeded',
      'organization_usage_limit_exceeded',
    ].some((code) => error.code === code) ||
    (error.code == null && error.type === 'insufficient_quota')
  );
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function blocks(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(object) : [];
}

async function requestText(
  provider: Provider,
  model: string,
  key: string,
  prompt: string,
  fetcher: typeof fetch,
  config: Endpoint,
  photos: string[] = [],
) {
  const { base_url, protocol } = endpoint(provider, config.base_url, config.protocol);
  const isOpenAI = protocol === 'responses';
  const headers = apiHeaders(provider, key);
  const contentInput = providerInput(protocol, prompt, photos);
  const body = isOpenAI
    ? { model, input: contentInput, store: false, max_output_tokens: 1024 }
    : { model, messages: [{ role: 'user', content: contentInput }], max_tokens: 1024 };
  try {
    const response = await fetcher(base_url + '/' + (protocol === 'chat' ? 'chat/completions' : protocol), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      if (response.status === 429) {
        const payload = object(await response.json().catch(() => null));
        if (quotaError(provider, object(payload.error)))
          throw new ProviderQuota('The AI provider reached its quota.');
      } else {
        await response.body?.cancel();
      }
      throw new Error('Provider request failed.');
    }
    const payload = object(await response.json());
    if (protocol === 'chat') {
      const answer = object(blocks(payload.choices)[0]?.message).content;
      if (typeof answer !== 'string' || !answer.trim()) throw Error('No provider output.');
      return key ? answer.trim().replaceAll(key, '[redacted]') : answer.trim();
    }
    const content = isOpenAI
      ? blocks(payload.output)
          .filter((item) => item.type === 'message')
          .flatMap((item) => blocks(item.content))
      : blocks(payload.content);
    const kind = isOpenAI ? 'output_text' : 'text';
    const text = content
      .filter((item) => item.type === kind && typeof item.text === 'string')
      .map((item) => item.text as string)
      .join('\n')
      .trim();
    if (!text) throw new Error('No provider output.');
    return key ? text.replaceAll(key, '[redacted]') : text;
  } catch (error) {
    if (error instanceof ProviderQuota) throw error;
    // Provider diagnostics can contain request content or credentials.
    throw new Error('The AI provider could not complete this prompt.');
  }
}

/** Only the authenticated gateway can call this handler. Each prompt selects one billing source explicitly. */
export function aiConnections(
  pool: Pool,
  seal: Transform,
  open: Transform,
  fetcher: typeof fetch = providerFetch,
) {
  let initialized: Promise<void> | undefined;
  function init() {
    initialized ??= inTransaction(pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(20261224, 5)');
      await client.query(`
        CREATE TABLE IF NOT EXISTS api_ai_connections (
          owner text NOT NULL,
          provider text NOT NULL,
          model text NOT NULL,
          daily_cap integer NOT NULL CHECK(daily_cap > 0),
          ciphertext text NOT NULL,
          PRIMARY KEY(owner, provider)
        );
        CREATE TABLE IF NOT EXISTS api_ai_daily (
          owner text NOT NULL,
          provider text NOT NULL,
          day date NOT NULL,
          used integer NOT NULL,
          PRIMARY KEY(owner, provider, day)
        );
        CREATE TABLE IF NOT EXISTS api_ai_workspace_daily (
          user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          owner text NOT NULL,
          provider text NOT NULL,
          day date NOT NULL,
          used integer NOT NULL,
          PRIMARY KEY(user_id, owner, provider, day)
        );
      `);
      await client.query(automationSchema);
      await client.query(
        'ALTER TABLE api_ai_connections ADD COLUMN IF NOT EXISTS base_url text, ADD COLUMN IF NOT EXISTS protocol text, ADD COLUMN IF NOT EXISTS no_auth boolean DEFAULT false',
      );
    }).catch((error) => {
      initialized = undefined;
      throw error;
    });
    return initialized;
  }

  function keyScope(owner: string, provider: Provider, config: Endpoint) {
    const original = 'api-ai:' + owner + ':' + provider;
    return config.base_url ? original + ':' + config.base_url : original;
  }
  const automation = aiAutomation(pool, async (choice, owner, connection, prompt, photos) => {
    try {
      return {
        text: await requestText(
          choice.provider,
          connection.model,
          open(keyScope(owner, choice.provider, connection), connection.ciphertext),
          prompt,
          fetcher,
          connection,
          photos,
        ),
      };
    } catch (error) {
      return { reason: error instanceof ProviderQuota ? 'quota' : 'provider_error' };
    }
  });

  return async (user: User, args: Record<string, unknown>): Promise<unknown> => {
    const action = args.action;
    await init();
    if (
      action === 'automaticPrompt' ||
      action === 'automationStatus' ||
      action === 'saveAutomation' ||
      action === 'saveSharedCap'
    )
      return automation(user, args);
    if (action === 'status') {
      const { rows } = await pool.query(
        `
        SELECT c.provider, CASE WHEN c.owner='shared' THEN 'shared' ELSE 'personal' END AS source,
          c.model,c.base_url AS "baseUrl",c.protocol, c.no_auth AS "noAuth", c.daily_cap AS "dailyCap", c.max_request_cost_cents AS "maxRequestCostCents",
          COALESCE(u.used,0) AS "usedToday",
          COALESCE(w.used,0) AS "usedByYouToday"
        FROM api_ai_connections c LEFT JOIN api_ai_daily u
          ON u.owner=c.owner AND u.provider=c.provider AND u.day=${utcDay}
        LEFT JOIN api_ai_workspace_daily w ON w.user_id=$1::uuid AND w.owner=c.owner
          AND w.provider=c.provider AND w.day=${utcDay}
        WHERE c.owner IN ($1::text,'shared') ORDER BY c.owner,c.provider
      `,
        [user.id],
      );
      return { connections: rows };
    }
    if (
      action !== 'models' &&
      action !== 'test' &&
      action !== 'save' &&
      action !== 'remove' &&
      action !== 'prompt'
    ) {
      throw new Error('Unknown AI connection action.');
    }
    const { provider, source } = args;
    if (
      (provider !== 'openai' && provider !== 'anthropic') ||
      (source !== 'personal' && source !== 'shared')
    ) {
      throw new Error('Choose an AI provider and billing source.');
    }
    if (source === 'shared' && action !== 'prompt' && user.role !== 'admin') {
      throw new Error('Only admins can configure a shared AI provider.');
    }
    const owner = source === 'shared' ? 'shared' : user.id;

    if (action === 'remove') {
      await pool.query('DELETE FROM api_ai_connections WHERE owner=$1 AND provider=$2', [owner, provider]);
      return { removed: true };
    }
    if (action === 'save' || action === 'test' || action === 'models') {
      const config = endpoint(provider, args.baseUrl, args.protocol);
      const { dailyCap, model, maxRequestCostCents } = args;
      let apiKey = args.apiKey;
      if (args.noAuth === true) {
        if (config.base_url === endpoint(provider, null, null).base_url)
          throw new EndpointError('This provider requires an API key.');
        apiKey = '';
      } else if (apiKey == null || apiKey === '') {
        const {
          rows: [existing],
        } = await pool.query<Connection>(
          'SELECT base_url,protocol,ciphertext FROM api_ai_connections WHERE owner=$1 AND provider=$2',
          [owner, provider],
        );
        if (
          !existing ||
          endpoint(provider, existing.base_url, existing.protocol).base_url !== config.base_url
        )
          throw new EndpointError('Enter a key for this endpoint. Saved keys stay with their original URL.');
        apiKey = open(keyScope(owner, provider, existing), existing.ciphertext);
      }
      if (typeof apiKey !== 'string' || (apiKey !== '' && !/^[!-~]{8,512}$/.test(apiKey)))
        throw new EndpointError('Enter a valid API key.');
      if (action !== 'save') {
        const models = await listModels(fetcher, provider, config.base_url, apiKey);
        return action === 'test'
          ? { count: models.length, listed: model ? models.includes(String(model)) : null }
          : { models };
      }
      if (maxRequestCostCents != null && (!validCents(maxRequestCostCents) || maxRequestCostCents === 0)) {
        throw new Error('The maximum request cost must be a positive number of AUD cents.');
      }
      if (
        typeof model !== 'string' ||
        !modelId.test(model) ||
        typeof dailyCap !== 'number' ||
        !Number.isInteger(dailyCap) ||
        dailyCap < 1 ||
        dailyCap > 1000
      ) {
        throw new Error('Provide a model, a valid credential, and a daily cap of 1 to 1000 requests.');
      }
      await pool.query(
        `
        INSERT INTO api_ai_connections(owner,provider,model,daily_cap,ciphertext,max_request_cost_cents,base_url,protocol,no_auth)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT(owner,provider) DO UPDATE SET model=EXCLUDED.model,daily_cap=EXCLUDED.daily_cap,
          ciphertext=EXCLUDED.ciphertext,base_url=EXCLUDED.base_url,protocol=EXCLUDED.protocol,no_auth=EXCLUDED.no_auth,max_request_cost_cents=EXCLUDED.max_request_cost_cents
      `,
        [
          owner,
          provider,
          model,
          dailyCap,
          seal(keyScope(owner, provider, config), apiKey),
          maxRequestCostCents ?? null,
          config.base_url,
          config.protocol,
          apiKey === '',
        ],
      );
      return { saved: true };
    }

    const photos = reviewPhotos(args.photos);
    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
    if (!prompt || Buffer.byteLength(prompt) > 16_000)
      throw new Error('Enter a prompt of up to 16000 bytes.');
    const connection = await inTransaction(pool, async (client) => {
      if (source === 'shared') await lockAiBudget(client);
      const {
        rows: [connection],
      } = await client.query<Connection>(
        `
        SELECT model,base_url,protocol,daily_cap,ciphertext,max_request_cost_cents FROM api_ai_connections WHERE owner=$1 AND provider=$2 FOR UPDATE
      `,
        [owner, provider],
      );
      if (!connection) throw new Error('This AI connection is unavailable.');
      if (source === 'shared') await reserveManualShared(client, connection.max_request_cost_cents);
      if (!(await reserveRequestCount(client, user.id, owner, provider, connection.daily_cap))) {
        throw new Error('This AI connection reached its daily request cap.');
      }
      return connection;
    });
    // Count dispatch attempts including failures. An ambiguous timeout might still be billed.
    const text = await requestText(
      provider,
      connection.model,
      open(keyScope(owner, provider, connection), connection.ciphertext),
      prompt,
      fetcher,
      connection,
      photos,
    );
    return { text, provider: provider as Provider, source: source as Source, model: connection.model };
  };
}
