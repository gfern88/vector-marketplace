// One browser per private workspace volume. Only status and explicitly scheduled find-only reads are supported.
import type { Area } from './australia.ts';
import { randomUUID } from 'node:crypto';
import { createConnection, createServer, type Socket } from 'node:net';
import { chmod, lstat, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { once } from 'node:events';

const maxFrame = 900_000;
const offline = () => ({ connected: false, tabConnected: false });
let client: Socket | undefined;
let ready = false;
const pending = new Map<string, (result: unknown) => void>();

function frame(message: unknown) {
  const data = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  return Buffer.concat([header, data]);
}

function accept(socket: Socket) {
  socket.on('error', () => socket.destroy());
  if (client) {
    socket.end(frame({ event: 'unavailable', error: 'Another companion is already connected.' }));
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
          socket.write(frame({ event: 'ready' }));
        } else if (typeof m?.id === 'string') {
          pending.get(m.id)?.(m.ok === true ? m.value : { state: 'failed' });
        }
      } catch {
        return socket.destroy();
      }
    }
  });
}

export async function browserRequest(method: string, args: Record<string, unknown>): Promise<unknown> {
  if (method !== 'status' && method !== 'searchMarketplace') throw new Error('Unsupported browser request.');
  const socket = client;
  if (!socket || !ready || socket.destroyed || pending.size >= 32) return offline();
  const id = randomUUID();
  return new Promise<unknown>((resolve) => {
    const timer = setTimeout(() => socket.destroy(), method === 'searchMarketplace' ? 30_000 : 5000);
    pending.set(id, (value) => {
      clearTimeout(timer);
      pending.delete(id);
      if (method === 'status') {
        const status = value as Record<string, unknown> | null;
        resolve(
          status?.connected === true
            ? {
                connected: true,
                tabConnected: status.tabConnected === true,
                version: status.version,
                protocol: status.protocol,
                readiness: status.readiness,
              }
            : offline(),
        );
      } else resolve(value);
    });
    socket.write(frame({ id, method, args, expiresAt: Date.now() + 5000 }));
  });
}

export async function startBrowserBridge(path = process.env.VECTOR_SOCKET): Promise<() => Promise<void>> {
  if (!path) return async () => {};
  const dir = await lstat(dirname(path));
  if (!dir.isDirectory() || dir.uid !== process.getuid!() || dir.mode & 0o077)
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
    } finally {
      probe.destroy();
    }
  }
  const server = createServer(accept);
  server.listen(path);
  await once(server, 'listening');
  await chmod(path, 0o600);
  return async () => {
    client?.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}

export type MarketplaceSearchResult = {
  state: 'completed' | 'offline' | 'challenge' | 'location' | 'failed';
  items?: { title: string; url: string; priceCents?: number; description?: string; photo?: string }[];
};
export async function searchMarketplace(
  query: string,
  area?: Area,
  enhanced = false,
): Promise<MarketplaceSearchResult> {
  const clean = query.trim();
  if (!clean || clean.length > 120) return { state: 'failed' };
  const value = await browserRequest('searchMarketplace', {
    query: clean,
    area,
    ...(enhanced ? { enhanced: true } : {}),
  });
  if (!value || typeof value !== 'object') return { state: 'offline' };
  const result = value as Record<string, unknown>;
  if (result.connected === false) return { state: 'offline' };
  if (result.state === 'offline' || result.state === 'challenge' || result.state === 'location')
    return { state: result.state };
  if (result.state !== 'completed' || !Array.isArray(result.items)) return { state: 'failed' };
  const items: NonNullable<MarketplaceSearchResult['items']> = [];
  for (const item of result.items.slice(0, 50)) {
    if (typeof item?.title === 'string' && typeof item?.url === 'string') {
      items.push({
        title: item.title,
        url: item.url,
        ...(Number.isSafeInteger(item.priceCents) ? { priceCents: item.priceCents } : {}),
        ...(typeof item.description === 'string' ? { description: item.description } : {}),
        ...(enhanced && typeof item.photo === 'string' ? { photo: item.photo } : {}),
      });
    }
  }
  return { state: 'completed', items };
}
