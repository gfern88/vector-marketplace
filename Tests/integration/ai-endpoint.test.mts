import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once, EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { endpoint, providerFetch, listModels, isPublic } from '../../apps/platform/ai-endpoint.ts';
import { deviceLogin, readDevicePrompt } from '../../apps/cli/device-login.mjs';

test('reject unsafe endpoints, credentials and private addresses', async () => {
  for (const base of [
    'file:///test',
    'http://api.example.net',
    'https://localhost',
    'https://127.1/v1',
    'https://[::ffff:127.0.0.1]',
    'https://user@host',
    'https://host/?x=1',
    'https://host/#fragment',
  ]) {
    assert.throws(() => endpoint('openai', base, 'responses'));
  }
  for (const address of [
    '10.0.0.5',
    '192.168.1.1',
    '100.71.1.1',
    '169.254.169.254',
    '::1',
    'fd00::10',
    '::ffff:172.17.0.2',
  ])
    assert.equal(isPublic(address), false);
  assert.equal(isPublic('8.8.8.8'), true);
  await assert.rejects(providerFetch('https://localhost/v1/models'), /Private/);
  assert.throws(() => endpoint('anthropic', null, 'chat'));
  assert.deepEqual(endpoint('anthropic', 'https://test.invalid/api/v1/messages/', null), {
    base_url: 'https://test.invalid/api/v1',
    protocol: 'messages',
  });
});
test('explicit host approval is per base, and the transport never follows redirects or relays provider diagnostics', async () => {
  const hits: string[] = [];
  const host = createServer((req, res) => {
    hits.push(req.url!);
    if (req.url === '/ok/models') res.end(JSON.stringify({ data: [{ id: 'a/model' }] }));
    else res.writeHead(302, { Location: '/another' }).end('private diagnostic');
  });
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const root = 'http://127.0.0.1:' + (host.address() as { port: number }).port;
  const old = process.env.VECTOR_AI_LOCAL_BASES;
  try {
    process.env.VECTOR_AI_LOCAL_BASES = root + '/ok,' + root + '/redirect';
    assert.deepEqual(await listModels(providerFetch, 'openai', root + '/ok', ''), ['a/model']);
    await assert.rejects(
      listModels(providerFetch, 'anthropic', root + '/redirect', 'fixture-value'),
      /HTTP 302/,
    );
    await assert.rejects(listModels(providerFetch, 'openai', root + '/other', ''), /Could not read/);
    assert.deepEqual(hits, ['/ok/models', '/redirect/models']);
  } finally {
    host.close();
    if (old === undefined) delete process.env.VECTOR_AI_LOCAL_BASES;
    else process.env.VECTOR_AI_LOCAL_BASES = old;
  }
});
test('Codex device flow relays only the user code, scopes polling and supports cancellation', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill() {
      this.emit('close', 1);
    },
  });
  const session = deviceLogin(() => child);
  const starting = session.begin();
  const sample =
    'https://auth.openai.com/codex/device\n2. Enter this one-time code (expires in 15 minutes)\n   ABCD-EFGH\n';
  assert.equal(readDevicePrompt(sample.replace('auth.openai.com', 'other.example')), undefined);
  child.stdout.write(sample.slice(0, 39));
  child.stdout.write(sample.slice(39));
  const { id, code } = await starting;
  assert.equal(code, 'ABCD-EFGH');
  assert.deepEqual(session.check('wrong', true), { state: 'expired' });
  assert.deepEqual(session.check(id, false), { state: 'pending' });
  assert.deepEqual(session.check(id, true), { state: 'cancelled' });
});
