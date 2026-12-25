import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { aiConnections } from '../../apps/platform/ai.ts';

const testDatabase = process.env.VECTOR_TEST_DATABASE_URL;

test(
  'manual providers isolate credentials and enforce shared caps atomically',
  { skip: !testDatabase },
  async () => {
    const control = new pg.Pool({ connectionString: testDatabase });
    const schema = 'ai_test_' + randomUUID().replaceAll('-', '');
    await control.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({ connectionString: testDatabase, options: `-c search_path=${schema}` });
    try {
      const admin = { id: randomUUID(), role: 'admin' };
      const first = { id: randomUUID(), role: 'user' };
      const other = { id: randomUUID(), role: 'user' };
      await pool.query('CREATE TABLE users(id uuid PRIMARY KEY)');
      await pool.query('INSERT INTO users VALUES($1),($2),($3)', [admin.id, first.id, other.id]);
      const sharedKey = 'synthetic-shared-credential';
      const personalKey = 'synthetic-personal-credential';
      const secrets = new Map<string, string>();
      const seal = (scope: string, value: string) => {
        const id = randomUUID();
        secrets.set(scope + ':' + id, value);
        return id;
      };
      const open = (scope: string, id: string) => {
        const value = secrets.get(scope + ':' + id);
        assert.ok(value);
        return value;
      };
      const calls: { target: string; options?: RequestInit }[] = [];
      const fetcher: typeof fetch = async (target, options) => {
        calls.push({ target: String(target), options });
        if (String(target).includes('anthropic')) {
          return Response.json({ content: [{ type: 'text', text: 'Anthropic result' }] });
        }
        return Response.json({
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'OpenAI result' }] }],
        });
      };
      const conn = aiConnections(pool, seal, open, fetcher);
      const shared = { provider: 'openai', source: 'shared' };
      const personal = { provider: 'anthropic', source: 'personal' };
      await assert.rejects(conn(first, { ...shared, action: 'save' }), /Only admins/);
      await assert.rejects(conn(first, { ...shared, action: 'remove' }), /Only admins/);
      await conn(admin, { ...shared, action: 'save', model: 'gpt-fixture', apiKey: sharedKey, dailyCap: 1 });
      await conn(first, {
        ...personal,
        action: 'save',
        model: 'claude-fixture',
        apiKey: personalKey,
        dailyCap: 1,
      });
      const status = JSON.stringify(await conn(other, { action: 'status' }));
      assert.ok(!status.includes('anthropic') && !status.includes(sharedKey));
      const ciphertexts = await pool.query('SELECT ciphertext FROM api_ai_connections');
      assert.ok(
        ciphertexts.rows.every((row) => row.ciphertext !== sharedKey && row.ciphertext !== personalKey),
      );
      await assert.rejects(conn(other, { ...personal, action: 'prompt', prompt: 'Test' }), /unavailable/);

      const requests = await Promise.allSettled(
        [first, other].map((user) => conn(user, { ...shared, action: 'prompt', prompt: 'Test' })),
      );
      assert.equal(requests.filter((result) => result.status === 'fulfilled').length, 1);
      assert.match(
        String(requests.find((result) => result.status === 'rejected')?.reason),
        /daily request cap/,
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].target, 'https://api.openai.com/v1/responses');
      assert.equal(new Headers(calls[0].options?.headers).get('authorization'), `Bearer ${sharedKey}`);
      assert.equal(JSON.parse(String(calls[0].options?.body)).store, false);
      const mine = await conn(first, { ...personal, action: 'prompt', prompt: 'Test' });
      assert.deepEqual(mine, { ...personal, model: 'claude-fixture', text: 'Anthropic result' });
      assert.equal(calls[1].target, 'https://api.anthropic.com/v1/messages');
      assert.equal(new Headers(calls[1].options?.headers).get('x-api-key'), personalKey);
      const usage = await pool.query('SELECT SUM(used)::int AS total FROM api_ai_workspace_daily');
      assert.equal(usage.rows[0].total, 2);

      await conn(first, { ...personal, action: 'remove' });
      await conn(first, {
        ...personal,
        action: 'save',
        model: 'claude-fixture',
        apiKey: personalKey,
        dailyCap: 1,
      });
      await assert.rejects(
        conn(first, { ...personal, action: 'prompt', prompt: 'Test' }),
        /daily request cap/,
      );
      const failed = aiConnections(
        pool,
        seal,
        open,
        async () => new Response('diagnostic with ' + personalKey, { status: 503 }),
      );
      await conn(first, {
        ...personal,
        action: 'save',
        model: 'claude-fixture',
        apiKey: personalKey,
        dailyCap: 2,
      });
      await assert.rejects(failed(first, { ...personal, action: 'prompt', prompt: 'Test' }), {
        message: 'The AI provider could not complete this prompt.',
      });
      await assert.rejects(
        conn(first, { ...personal, action: 'prompt', prompt: 'Test' }),
        /daily request cap/,
      );
    } finally {
      await pool.end();
      await control.query(`DROP SCHEMA ${schema} CASCADE`);
      await control.end();
    }
  },
);

async function automationFixture() {
  const control = new pg.Pool({ connectionString: testDatabase });
  const schema = 'ai_test_' + randomUUID().replaceAll('-', '');
  await control.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: testDatabase, options: `-c search_path=${schema}` });
  const admin = { id: randomUUID(), role: 'admin' };
  const first = { id: randomUUID(), role: 'user' };
  const other = { id: randomUUID(), role: 'user' };
  await pool.query("CREATE TABLE users(id uuid PRIMARY KEY, status text NOT NULL DEFAULT 'active')");
  await pool.query('INSERT INTO users(id) VALUES($1),($2),($3)', [admin.id, first.id, other.id]);
  const secrets = new Map<string, string>();
  const seal = (owner: string, content: string) => {
    const id = randomUUID();
    secrets.set(owner + id, content);
    return id;
  };
  const open = (owner: string, id: string) => {
    const secret = secrets.get(owner + id);
    assert.ok(secret);
    return secret;
  };
  return {
    pool,
    admin,
    first,
    other,
    seal,
    open,
    async stop() {
      await pool.end();
      await control.query(`DROP SCHEMA ${schema} CASCADE`);
      await control.end();
    },
  };
}

const primary = { provider: 'openai', source: 'personal' };
const backup = { provider: 'anthropic', source: 'personal' };
const config = {
  action: 'saveAutomation',
  enabled: true,
  fallbackEnabled: true,
  primary,
  backup,
  dailyCapCents: 35,
};

function saveConnection(connection: typeof primary, maxRequestCostCents?: number) {
  return {
    ...connection,
    action: 'save',
    apiKey: 'synthetic-provider-credential',
    model: 'fixture-model',
    dailyCap: 10,
    maxRequestCostCents,
  };
}

function automaticPrompt(requestId = randomUUID()) {
  return { action: 'automaticPrompt', requestId, prompt: 'Summarize the synthetic listing.' };
}

function providerSuccess(url: string) {
  return url.includes('anthropic')
    ? Response.json({ content: [{ type: 'text', text: 'Backup summary' }] })
    : Response.json({
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Primary summary' }] }],
      });
}

test(
  'automatic AI is opt-in, uses only quota fallback and reuses stored results',
  { skip: !testDatabase },
  async () => {
    const f = await automationFixture();
    const requested: string[] = [];
    let behavior = 'quota';
    const conn = aiConnections(f.pool, f.seal, f.open, async (target) => {
      const url = String(target);
      requested.push(url);
      if (url.includes('anthropic')) {
        return behavior === 'backup_failure'
          ? Response.json({ error: { message: 'synthetic diagnostic' } }, { status: 503 })
          : providerSuccess(url);
      }
      return behavior === 'nonquota'
        ? Response.json({ error: { code: 'flex_unavailable' } }, { status: 429 })
        : Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 });
    });
    try {
      await conn(f.first, saveConnection(primary, 5));
      await conn(f.first, saveConnection(backup, 6));
      assert.deepEqual(await conn(f.first, automaticPrompt()), {
        status: 'paused',
        reason: 'automation_disabled',
        fallbackUsed: false,
      });
      assert.equal(requested.length, 0);

      await conn(f.first, { ...config, fallbackEnabled: false, backup: null });
      assert.match(JSON.stringify(await conn(f.first, automaticPrompt())), /"reason":"quota"/);
      assert.equal(requested.length, 1);

      await conn(f.first, config);
      behavior = 'nonquota';
      assert.match(JSON.stringify(await conn(f.first, automaticPrompt())), /"status":"failed"/);
      assert.equal(requested.length, 2);

      behavior = 'quota';
      const request = automaticPrompt();
      const result = await conn(f.first, request);
      assert.deepEqual(result, {
        status: 'completed',
        text: 'Backup summary',
        ...backup,
        fallbackUsed: true,
      });
      assert.deepEqual(await conn(f.first, request), result);
      await assert.rejects(conn(f.first, { ...request, prompt: 'Different request' }), /different prompt/);
      assert.equal(requested.length, 4);

      behavior = 'backup_failure';
      const failed = await conn(f.first, automaticPrompt());
      assert.deepEqual(failed, { status: 'failed', reason: 'provider_error', ...backup, fallbackUsed: true });
      assert.equal(requested.length, 6);
      const status = (await conn(f.first, { action: 'automationStatus' })) as {
        reservedTodayCents: number;
        activity: { event: string }[];
      };
      assert.equal(status.reservedTodayCents, 32);
      assert.equal(status.activity.filter((row) => row.event === 'primary_quota').length, 2);
      assert.equal(status.activity.filter((row) => row.event === 'fallback_reserved').length, 2);
    } finally {
      await f.stop();
    }
  },
);

test(
  'automatic reservations enforce both monetary caps across concurrent operations',
  { skip: !testDatabase },
  async () => {
    const f = await automationFixture();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let calls = 0;
    const conn = aiConnections(f.pool, f.seal, f.open, async (target) => {
      calls++;
      entered.resolve();
      await release.promise;
      return providerSuccess(String(target));
    });
    let pending: Promise<unknown> | undefined;
    const shared = { provider: 'openai', source: 'shared' };
    try {
      await conn(f.admin, saveConnection(shared));
      await conn(f.admin, { action: 'saveSharedCap', dailyCapCents: 10 });
      const settings = { ...config, primary: shared, backup: null, fallbackEnabled: false, dailyCapCents: 7 };
      await conn(f.first, settings);
      await conn(f.other, settings);
      assert.match(JSON.stringify(await conn(f.first, automaticPrompt())), /cost_unknown/);
      assert.equal(calls, 0);

      await conn(f.admin, saveConnection(shared, 6));
      const request = automaticPrompt();
      pending = conn(f.first, request);
      await entered.promise;
      assert.deepEqual(await conn(f.first, request), { status: 'running' });
      assert.match(JSON.stringify(await conn(f.first, automaticPrompt())), /workspace_spend_cap/);
      assert.match(JSON.stringify(await conn(f.other, automaticPrompt())), /shared_spend_cap/);
      assert.equal(
        (await f.pool.query('SELECT cents FROM api_ai_spend WHERE owner=$1', [f.other.id])).rowCount,
        0,
      );
      await assert.rejects(
        conn(f.other, { ...shared, action: 'prompt', prompt: 'Manual test' }),
        /shared AI request exceeds/,
      );
      assert.equal(calls, 1);
      release.resolve();
      assert.match(JSON.stringify(await pending), /Primary summary/);
    } finally {
      release.resolve();
      await pending?.catch(() => {});
      await f.stop();
    }
  },
);

test(
  'completed search reviews only opted-in titles once, without replaying browser work',
  { skip: !testDatabase },
  async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { createWorker } = await import('../../apps/api/worker.ts');
    const db = new DatabaseSync(':memory:');
    const f = await automationFixture();
    const prompts: string[] = [];
    const conn = aiConnections(f.pool, f.seal, f.open, async (target, init) => {
      prompts.push(String(init?.body));
      if (String(target).includes('openai'))
        return Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 });
      return providerSuccess(String(target));
    });
    let searches = 0;
    const worker = createWorker(
      db,
      async () => {
        searches++;
        return {
          state: 'completed',
          items: Array.from({ length: 13 }, (_, n) => ({
            title: 'Desk ' + n,
            url: 'https://www.facebook.com/marketplace/item/' + n + '/',
          })),
        };
      },
      async () => true,
      undefined,
      (requestId, titles) =>
        conn(f.first, { action: 'automaticPrompt', requestId, prompt: JSON.stringify(titles) }),
    );
    try {
      await conn(f.first, saveConnection(primary, 5));
      await conn(f.first, saveConnection(backup, 5));
      await conn(f.first, config);
      for (const review of [false, true]) {
        worker.command({ action: 'enqueue', permission: 'find_only', query: 'private query', review });
        await worker.tick();
      }
      for (
        let n = 0;
        n < 100 && worker.command({ action: 'status' }).jobs[1].review?.status !== 'completed';
        n++
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(worker.command({ action: 'status' }).jobs[1].review.text, 'Backup summary');
      await worker.tick();
      assert.equal(prompts.length, 2);
      assert.equal(searches, 2);
      assert.match(prompts[0], /Desk 9/);
      assert.doesNotMatch(prompts[0], /Desk 10|private query|facebook/);
    } finally {
      await worker.close();
      db.close();
      await f.stop();
    }
  },
);

test(
  'custom connections bind keys to the URL and use the selected protocol for manual and automatic requests',
  { skip: !testDatabase },
  async () => {
    const f = await automationFixture();
    const calls: string[] = [];
    const root = 'https://models.example.invalid/api/v1';
    const preset = {
      ...saveConnection(primary, 5),
      protocol: 'chat',
      baseUrl: root + '/chat/completions',
      model: 'org/model:latest',
    };
    const conn = aiConnections(f.pool, f.seal, f.open, async (target, init) => {
      calls.push(String(target));
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + preset.apiKey);
      if (init?.method === 'GET')
        return Response.json({
          data: [{ id: preset.model }, { id: preset.model }, { id: preset.apiKey }, { id: '<bad>' }],
        });
      assert.equal(JSON.parse(String(init?.body)).model, preset.model);
      return Response.json({ choices: [{ message: { content: 'Custom reply' } }] });
    });
    try {
      assert.deepEqual(await conn(f.first, { ...preset, action: 'test' }), { count: 1, listed: true });
      await conn(f.first, preset);
      const saved = { ...preset, action: 'models', apiKey: '' };
      assert.deepEqual(await conn(f.first, saved), { models: [preset.model] });
      await assert.rejects(
        conn(f.first, { ...saved, baseUrl: 'https://different.example.invalid/v1' }),
        /original URL/,
      );
      await assert.rejects(conn(f.other, saved), /original URL/);
      await assert.rejects(conn(f.first, { ...saved, source: 'shared' }), /admins/);
      await conn(f.first, { ...saved, action: 'save' });
      assert.deepEqual(await conn(f.first, { ...primary, action: 'prompt', prompt: 'hello' }), {
        ...primary,
        text: 'Custom reply',
        model: preset.model,
      });
      await conn(f.first, { ...config, backup: null, fallbackEnabled: false });
      const auto = (await conn(f.first, automaticPrompt())) as { text: string };
      assert.equal(auto.text, 'Custom reply');
      assert.deepEqual(
        calls,
        ['/models', '/models', '/chat/completions', '/chat/completions'].map((p) => root + p),
      );
    } finally {
      await f.stop();
    }
  },
);

test(
  'photo blocks use the selected API format and preserve automated billing and deduplication',
  { skip: !testDatabase },
  async () => {
    const f = await automationFixture(),
      photos = ['data:image/jpeg;base64,/9j/abcd'];
    const bodies: any[] = [];
    const conn = aiConnections(f.pool, f.seal, f.open, async (target, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      if (String(target).endsWith('/chat/completions'))
        return Response.json({ choices: [{ message: { content: 'analysis' } }] });
      return providerSuccess(String(target));
    });
    try {
      await conn(f.first, saveConnection(primary, 5));
      await conn(f.first, { ...config, backup: null, fallbackEnabled: false });
      const job = { ...automaticPrompt(), photos };
      await conn(f.first, job);
      await conn(f.first, job);
      assert.equal(bodies.length, 1);
      assert.equal(bodies[0].input[0].content[1].image_url, photos[0]);
      await conn(f.first, { ...saveConnection(primary, 5), protocol: 'chat' });
      await conn(f.first, { ...primary, action: 'prompt', prompt: 'check', photos });
      assert.equal(bodies[1].messages[0].content[1].image_url.url, photos[0]);
      await conn(f.first, saveConnection(backup, 5));
      await conn(f.first, { ...backup, action: 'prompt', prompt: 'check', photos });
      assert.equal(bodies[2].messages[0].content[1].source.data, '/9j/abcd');
      await assert.rejects(
        conn(f.first, {
          ...backup,
          action: 'prompt',
          prompt: 'check',
          photos: ['https://other.invalid/image'],
        }),
      );
    } finally {
      await f.stop();
    }
  },
);
