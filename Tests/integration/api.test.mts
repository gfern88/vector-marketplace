import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createApp } from '../../apps/api/server.ts';

const headers = { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' };

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'vector-api-test-'));
  const staticRoot = join(directory, 'web');
  mkdirSync(staticRoot);
  writeFileSync(join(staticRoot, 'index.html'), '<title>Marketplace AI</title>');
  return { directory, staticRoot };
}

test('the loopback API serves the UI and verifies host and origin', async () => {
  const paths = fixture();
  const app = createApp(paths);
  try {
    const page = await app.inject({ url: '/', headers });
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /Marketplace AI/);
    assert.equal(page.headers['x-frame-options'], 'DENY');
    const health = await app.inject({ url: '/healthz', headers: { host: headers.host } });
    assert.deepEqual(health.json(), { ok: true });

    const request = { url: '/api/v1/bridge', method: 'POST', payload: { id: 'a', method: 'load', args: {} } } as const;
    for (const blockedHeaders of [
      { ...headers, host: 'rebound.example:3000' },
      { ...headers, host: '127.0.0.1:9999' },
      { ...headers, origin: 'http://rebound.example:3000' },
      { host: headers.host },
    ]) {
      const blocked = await app.inject({ ...request, headers: blockedHeaders });
      assert.equal(blocked.statusCode, 403);
      assert.equal(blocked.headers['access-control-allow-origin'], undefined);
    }
    const load = await app.inject({ ...request, headers });
    assert.deepEqual(load.json(), {
      id: 'a', ok: true, value: { state: '', dataPath: paths.directory }, revision: 0,
    });
    assert.equal(load.headers['cache-control'], 'no-store');
    for (const method of ['browserAction', 'preparePhoto', 'infer', 'cancel', 'unknown', 'constructor']) {
      const denied = await app.inject({ ...request, headers, payload: { id: 'blocked', method, args: {} } });
      assert.equal(denied.statusCode, 503);
      assert.equal(denied.json().id, 'blocked');
      assert.equal(denied.json().ok, false);
    }
  } finally {
    await app.close();
    rmSync(paths.directory, { recursive: true, force: true });
  }
});

test('SQLite accepts a legacy workspace, rejects stale saves, retains backups, and survives restart', async () => {
  const paths = fixture();
  const legacy = new DatabaseSync(join(paths.directory, 'vector.sqlite'));
  const original = '{"version":1,"rows":[]}';
  legacy.exec('CREATE TABLE documents(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  legacy.prepare("INSERT INTO documents(key,value) VALUES('workspace', ?)").run(original);
  legacy.close();
  let app = createApp(paths);
  const call = (method: string, args: Record<string, unknown> = {}, revision?: number) => app.inject({
    method: 'POST', url: '/api/v1/bridge', headers, payload: { id: 'test', method, args, revision },
  });
  try {
    const loaded = (await call('load')).json();
    assert.equal(loaded.revision, 0);
    assert.equal(loaded.value.state, original);

    assert.equal((await call('save', { state: '[]' }, 0)).statusCode, 400);
    assert.equal((await call('save', { state: original })).statusCode, 400);

    const proposals = ['{"version":1,"rows":[1]}', '{"version":1,"rows":[2]}'];
    const responses = await Promise.all(proposals.map(state => call('save', { state }, 0)));
    const accepted = responses.findIndex(response => response.statusCode === 200);
    assert.notEqual(accepted, -1);
    assert.equal(responses[accepted].json().revision, 1);
    const stale = responses[1 - accepted];
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().id, 'test');
    const committed = proposals[accepted];

    const exported = (await call('export', { text: committed })).json();
    assert.deepEqual(exported.value, { saved: true, text: committed });
    for (let index = 0; index < 21; index++) {
      const backup = await call('backup');
      assert.equal(backup.statusCode, 200);
      assert.equal(readFileSync(backup.json().value.path, 'utf8'), committed);
    }
    assert.equal(readdirSync(join(paths.directory, 'Backups')).length, 20);

    await app.close();
    app = createApp(paths);
    const restarted = (await call('load')).json();
    assert.equal(restarted.revision, 1);
    assert.equal(restarted.value.state, committed);
  } finally {
    await app.close();
    rmSync(paths.directory, { recursive: true, force: true });
  }
});
