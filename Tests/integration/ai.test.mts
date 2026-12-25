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
