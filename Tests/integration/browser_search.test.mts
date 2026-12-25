import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { searchMarketplace, startBrowserBridge } from '../../apps/api/browser.ts';
function frame(value: unknown) {
  const b = Buffer.from(JSON.stringify(value)),
    h = Buffer.alloc(4);
  h.writeUInt32LE(b.length);
  return Buffer.concat([h, b]);
}
test('find-only search reports offline without a connected companion', async () =>
  assert.deepEqual(await searchMarketplace('chair'), { state: 'offline' }));
test('searchMarketplace sends only bounded query and returns the synthetic title/link result', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vector-search-')),
    path = join(dir, 'chrome.sock'),
    stop = await startBrowserBridge(path),
    socket = createConnection(path);
  t.after(async () => {
    socket.destroy();
    await stop();
    await rm(dir, { recursive: true });
  });
  await once(socket, 'connect');
  socket.once('data', () => {});
  socket.write(frame({ event: 'hello' }));
  await once(socket, 'data');
  const result = searchMarketplace('  chair  ');
  const request = JSON.parse((await once(socket, 'data'))[0].subarray(4));
  assert.equal(request.method, 'searchMarketplace');
  assert.deepEqual(request.args, { query: 'chair' });
  socket.write(
    frame({
      id: request.id,
      ok: true,
      value: {
        state: 'completed',
        items: [{ title: 'Chair', url: 'https://www.facebook.com/marketplace/item/42/' }],
      },
    }),
  );
  assert.deepEqual(await result, {
    state: 'completed',
    items: [{ title: 'Chair', url: 'https://www.facebook.com/marketplace/item/42/' }],
  });
});
test('invalid search query fails without sending a request', async () =>
  assert.deepEqual(await searchMarketplace(' '.repeat(2)), { state: 'failed' }));
