import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createConnection} from 'node:net';
import {mkdtemp, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {startBrowserBridge, browserRequest} from '../../apps/api/browser.ts';

function frame(message: unknown) {
  const payload = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  return Buffer.concat([header,payload]);
}

test('socket accepts one client, handles split messages and fails closed on disconnect', {timeout:10000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'vector-test-'));
  const path = join(dir,'chrome.sock');
  const stop = await startBrowserBridge(path);
  const socket = createConnection(path);
  await once(socket,'connect');
  t.after(async () => {socket.destroy(); await stop(); await rm(dir,{recursive:true});});
  assert.equal((await stat(path)).mode & 0o777,0o600);
  const hello = frame({event:'hello'});
  socket.write(hello.subarray(0,3));
  socket.write(hello.subarray(3));
  assert.deepEqual((await once(socket,'data'))[0],frame({event:'ready'}));
  const second = createConnection(path);
  assert.equal(JSON.parse((await once(second,'data'))[0].subarray(4)).event,'unavailable');
  second.destroy();
  await assert.rejects(browserRequest('action',{}));
  const pending = browserRequest('status',{});
  const request = JSON.parse((await once(socket,'data'))[0].subarray(4));
  assert.equal(request.method,'status');
  assert.ok(request.expiresAt>Date.now());
  socket.write(Buffer.concat([frame({id:'unexpected'}),frame({
    id:request.id,ok:true,value:{connected:true,tabConnected:false,version:'fixture'}
  })]));
  assert.equal((await pending as {version:string}).version,'fixture');
  const abandoned = browserRequest('status',{});
  await once(socket,'data');
  const oversized = Buffer.alloc(4);
  oversized.writeUInt32LE(900001);
  socket.write(oversized);
  assert.deepEqual(await abandoned,{connected:false,tabConnected:false});
});
