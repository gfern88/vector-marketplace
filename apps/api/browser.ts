// One browser per private workspace volume. The preview deliberately only permits status.
import { randomUUID } from 'node:crypto';
import { createConnection, createServer, type Socket } from 'node:net';
import { chmod, lstat, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { once } from 'node:events';

const maxFrame = 900_000;
const offline = () => ({connected:false, tabConnected:false});
let client: Socket | undefined;
let ready = false;
const pending = new Map<string, (result:unknown) => void>();

function frame(message: unknown) {
  const data = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  return Buffer.concat([header, data]);
}

function accept(socket: Socket) {
  socket.on('error', () => socket.destroy());
  if (client) {
    socket.end(frame({event:'unavailable', error:'Another companion is already connected.'}));
    return;
  }
  client = socket;
  let buffered: Buffer = Buffer.alloc(0);
  const handshake = setTimeout(() => socket.destroy(), 5000);
  socket.once('close', () => {
    clearTimeout(handshake);
    if (client !== socket) return;
    client = undefined;
    ready = false;
    for (const done of pending.values()) done(offline());
  });
  socket.on('data', (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 4) {
      const length = buffered.readUInt32LE();
      if (!length || length > maxFrame) return socket.destroy();
      if (buffered.length < length + 4) return;
      const payload = buffered.subarray(4, length + 4);
      buffered = buffered.subarray(length + 4);
      try {
        const m = JSON.parse(payload.toString('utf8'));
        if (!ready) {
          if (m?.event !== 'hello') return socket.destroy();
          clearTimeout(handshake);
          ready = true;
          socket.write(frame({event:'ready'}));
        } else if (typeof m?.id === 'string') {
          pending.get(m.id)?.(m.ok === true ? m.value : offline());
        }
      } catch { return socket.destroy(); }
    }
  });
}

export async function browserRequest(method: string, args: Record<string, unknown>): Promise<unknown> {
  if (method !== 'status' && method !== 'searchMarketplace') throw new Error('Unsupported browser request.');
  const socket = client;
  if (!socket || !ready || socket.destroyed || pending.size >= 32) return offline();
  const id = randomUUID();
  return new Promise(resolve => {
    const timer = setTimeout(() => socket.destroy(), method === 'searchMarketplace' ? 45_000 : 5000);
    pending.set(id, value => {
      clearTimeout(timer);
      pending.delete(id);
      resolve(value);
    });
    socket.write(frame({id, method, args, expiresAt:Date.now()+5000}));
  });
}

export async function startBrowserBridge(path = process.env.VECTOR_SOCKET): Promise<() => Promise<void>> {
  if (!path) return async () => {};
  const dir = await lstat(dirname(path));
  if (!dir.isDirectory() || dir.uid !== process.getuid!() || (dir.mode & 0o077))
    throw new Error('Browser socket requires a private directory owned by the workspace user.');
  // Only recover a dead socket. Never unlink a regular file or a running listener.
  const existing = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (existing) {
    if (!existing.isSocket() || existing.uid !== dir.uid) throw new Error('Unexpected socket path');
    const probe = createConnection(path);
    try {
      await once(probe, 'connect');
      throw new Error('Browser bridge already running');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw e;
      await unlink(path);
    } finally { probe.destroy(); }
  }
  const server = createServer(accept);
  server.listen(path);
  await once(server,'listening');
  await chmod(path,0o600);
  return async () => {
    client?.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  };
}

export type MarketplaceSearchResult = {state:'completed'|'offline'|'challenge'|'failed',items?:{title:string,url:string}[]};
export async function searchMarketplace(query:string):Promise<MarketplaceSearchResult>{
  const clean=query.trim();
  if(!clean||clean.length>120)return {state:'failed'};
  const value=await browserRequest('searchMarketplace',{query:clean});
  if(!value||typeof value!=='object')return {state:'offline'};
  const result=value as Record<string,unknown>;
  if(result.connected===false)return {state:'offline'};
  if(['completed','offline','challenge','failed'].includes(String(result.state))){
    if(result.state==='completed'&&Array.isArray(result.items))return {state:'completed',items:result.items.filter((x):x is {title:string,url:string}=>!!x&&typeof x==='object'&&typeof (x as any).title==='string'&&typeof (x as any).url==='string').slice(0,50)};
    return {state:result.state as MarketplaceSearchResult['state']};
  }
  return {state:'failed'};
}
