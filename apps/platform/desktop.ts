import { randomBytes, createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { WebSocket, WebSocketServer, createWebSocketStream } from 'ws';
import { currentUser } from './auth.ts';

import { takeOver } from './worker-access.ts';

const bind = (cookie: string) => createHash('sha256').update(cookie).digest('hex');

export function desktops(
  app: FastifyInstance,
  pool: Pool,
  origin: URL,
  ready: (id: string) => Promise<boolean>,
) {
  const tickets = new Map<string, { id: string; session: string; expiry: number }>();
  const active = new Set<{ id: string; session: string; close: () => void }>();
  const opening = new Set<string>();
  const occupied = (id: string) => opening.has(id) || [...active].some(c => c.id === id);
  const ws = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 8 * 1024 * 1024 });
  const cleanup = setInterval(() => {
    for (const [key, v] of tickets) if (v.expiry <= Date.now()) tickets.delete(key);
  }, 30000);
  cleanup.unref();
  function disconnect(id?: string, cookie?: string) {
    const match = (c: { id: string; session: string }) =>
      (!id || c.id === id) && (!cookie || bind(cookie) === c.session);
    for (const [k, c] of tickets) if (match(c)) tickets.delete(k);
    for (const c of active) if (match(c)) c.close();
  }
  app.addHook('preClose', async () => {
    clearInterval(cleanup);
    disconnect();
    ws.close();
  });
  app.get('/desktop/', async (req, reply) => {
    const cookie = req.headers.cookie || '';
    const user = await currentUser(pool, cookie);
    if (!user || user.role !== 'user' || !(await ready(user.id))) return reply.redirect('/account/');
    const ticket = randomBytes(32).toString('hex');
    tickets.set(ticket, { session: bind(cookie), id: user.id, expiry: Date.now() + 30000 });
    return reply.type('text/html').send(`<!doctype html><meta charset=utf-8>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Marketplace AI · Browser</title>
      <style>body{margin:0;display:flex;flex-direction:column;height:100dvh;background:#09131e;color:#c6daea;font:14px system-ui}
      header{display:flex;justify-content:space-between;padding:12px 18px}a{color:#66dfda}main{flex:1;min-height:0}</style>
      <header><a href="/">← Workspace</a><span>Searches paused · Resume in Find listings after closing this view</span><span id="status">Connecting to Chromium…</span><a href="/desktop/">Reconnect</a></header>
      <main></main><script type="module">
      import RFB from '/desktop/core/rfb.js';
      const status=document.querySelector('#status');
      const dest=new URL('/desktop/ws/${ticket}',location.href);
      dest.protocol=location.protocol==='https:'?'wss:':'ws:';
      const rfb=new RFB(document.querySelector('main'),dest.href);
      rfb.scaleViewport=true;
      rfb.addEventListener('connect',()=>status.textContent='Connected to Chromium');
      rfb.addEventListener('disconnect',()=>{status.textContent='Disconnected';document.querySelector('main').replaceChildren()});
      addEventListener('pagehide',()=>rfb.disconnect());
      </script>`);
  });
  app.server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const deny = () => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    const key = /^\/desktop\/ws\/([a-f0-9]{64})$/.exec(req.url || '')?.[1];
    if (!key || req.headers.host !== origin.host || req.headers.origin !== origin.origin) return deny();
    const cookie = req.headers.cookie || '';
    const ticket = tickets.get(key);
    if (!ticket || ticket.session !== bind(cookie) || ticket.expiry <= Date.now()) return deny();
    tickets.delete(key);
    try {
      const authorised = async () =>
        (await currentUser(pool, cookie))?.id === ticket.id && (await ready(ticket.id));
      if (!(await authorised())) return deny();
      if (opening.has(ticket.id)) return deny();
      opening.add(ticket.id);
      try {
        await takeOver(ticket.id);
        if (socket.destroyed || !(await authorised())) return deny();
      } finally {
        opening.delete(ticket.id);
      }
      ws.handleUpgrade(req, socket, head, (front) => {
        const back = new WebSocket('ws://browser-' + ticket.id + ':6080/websockify', ['binary'], {
          perMessageDeflate: false,
          handshakeTimeout: 5000,
          maxPayload: 32 * 1024 * 1024,
        });
        const connection = { id: ticket.id, session: ticket.session, close };
        active.add(connection);
        const expiry = setInterval(() => {
          void authorised()
            .then((ok) => {
              if (!ok) close();
            })
            .catch(close);
        }, 3000);
        function close() {
          if (!active.delete(connection)) return;
          clearInterval(expiry);
          back.terminate();
          front.terminate();
        }
        front.on('close', close).on('error', close);
        back.on('close', close).on('error', close);
        back.once('open', () => {
          if (!active.has(connection)) return;
          const a = createWebSocketStream(front),
            b = createWebSocketStream(back);
          a.on('error', close);
          b.on('error', close);
          a.pipe(b).pipe(a);
        });
      });
    } catch {
      socket.destroy();
    }
  });
  return Object.assign(disconnect, { occupied });
}
