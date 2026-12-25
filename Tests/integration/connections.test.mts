import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { credentialStore } from '../../apps/platform/connections.ts';
import { cliHandler } from '../../apps/cli/server.mjs';

test('provider storage binds ciphertext to owner and provider', () => {
  const store = credentialStore(randomBytes(32).toString('hex'));
  const cipher = store.seal('member:calendar', 'synthetic fixture');
  assert.notEqual(cipher, store.seal('member:calendar', 'synthetic fixture'));
  assert.equal(store.open('member:calendar', cipher), 'synthetic fixture');
  assert.throws(() => store.open('other:calendar', cipher));
  assert.throws(() => store.open('member:ai', cipher));
  assert.throws(() => credentialStore(''));
});
test('CLI runner limits commands and passes prompt only via stdin', async () => {
  const executions: unknown[][] = [];
  const invoke = cliHandler(async (...args: unknown[]) => {
    executions.push(args);
    return 'synthetic';
  });
  const prompt = '--test-text';
  assert.deepEqual(await invoke({ action: 'status' }), { codex: true, claude: true });
  for (const provider of ['codex', 'claude']) {
    assert.deepEqual(await invoke({ action: 'prompt', provider, prompt }), { text: 'synthetic' });
    const [binary, flags, input] = executions.at(-1)!;
    assert.equal(binary, provider);
    assert.ok(!JSON.stringify(flags).includes(prompt));
    assert.equal(input, prompt);
    assert.deepEqual(await invoke({ action: 'logout', provider }), { ok: true });
  }
  const count = executions.length;
  for (const provider of ['x', 'constructor', '__proto__', ['claude']])
    await assert.rejects(invoke({ action: 'prompt', provider, prompt }));
  await assert.rejects(invoke({ action: 'login', provider: 'codex' }));
  assert.equal(executions.length, count);
});
test('CLI calls serialize access to a workspace and suppress diagnostics', async () => {
  const { promise, reject } = Promise.withResolvers<void>();
  const invoke = cliHandler(() => promise);
  const first = invoke({ action: 'status' });
  await assert.rejects(invoke({ action: 'logout', provider: 'codex' }), /Busy/);
  reject(Error('diagnostic'));
  assert.deepEqual(await first, { codex: false, claude: false });
});
