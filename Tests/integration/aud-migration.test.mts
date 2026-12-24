import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('legacy currency requires confirmation and backup, foreign amounts stay untouched', async () => {
  for (const [currency, consent, expected] of [
    ['AUD', false, ['load']],
    ['CAD', true, ['load', 'download']],
    [undefined, false, ['load', 'confirm', 'download']],
    [undefined, true, ['load', 'confirm', 'backup', 'save']],
  ] as const) {
    const actions: string[] = [];
    const state = JSON.stringify({ version: 1, currency, rows: [{ cost: 21.75 }] });
    const { promise, resolve } = Promise.withResolvers<{ ok: boolean; value: { state: string } }>();
    const window = {
      vectorReceive: resolve,
      confirm() {
        actions.push('confirm');
        return consent;
      },
    };
    const sandbox = {
      window,
      URL,
      Blob,
      setTimeout: (fn: () => void) => fn(),
      document: {
        createElement: () => ({
          click() {
            actions.push('download');
          },
        }),
      },
      fetch: async (_url: string, options: { body: string }) => {
        const { method, args, revision } = JSON.parse(options.body);
        actions.push(method);
        if (method === 'save') {
          assert.equal(revision, 4);
          assert.deepEqual(JSON.parse(args.state), { ...JSON.parse(state), currency: 'AUD' });
        }
        return { status: 200, ok: true, json: async () => ({ ok: true, revision: 4, value: { state } }) };
      },
    };
    runInNewContext(readFileSync('Web/linux.js', 'utf8'), sandbox);
    runInNewContext("window.webkit.messageHandlers.vector.postMessage({id:'first',method:'load'})", sandbox);
    const result = await promise;
    assert.deepEqual(actions, expected);
    assert.equal(result.ok, !actions.includes('download'));
    if (result.ok) assert.equal(JSON.parse(result.value.state).currency, 'AUD');
  }
});
