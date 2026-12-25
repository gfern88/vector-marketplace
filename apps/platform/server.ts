import { registerPush } from './push.ts';
import { registerConnections } from './connections.ts';
import { estimateDeal } from '../api/australia.ts';
import fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import staticFiles from '@fastify/static';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import { currentUser, registerAuth } from './auth.ts';
import { openDatabase } from './db.ts';
import { lifecycle, provision, type Provisioner } from './lifecycle.ts';
import { permissionServer } from './worker-access.ts';
import { once } from 'node:events';
import { desktops } from './desktop.ts';

const root = resolve(import.meta.dirname, '../..');
const web = resolve(root, 'build/linux/web');

export async function gateway(pool: Pool, perform: Provisioner = provision) {
  const origin = new URL(process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:3100');
  if (process.env.PUBLIC_ORIGIN && process.env.PUBLIC_ORIGIN !== origin.origin)
    throw new Error('PUBLIC_ORIGIN must be a canonical origin without a path or trailing slash');
  if (
    origin.protocol !== 'https:' &&
    !(origin.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(origin.hostname))
  )
    throw new Error('Use HTTPS for all non-loopback access');
  const html = await readFile(resolve(web, 'index.html'), 'utf8');
  const app = fastify({ bodyLimit: 4096, requestTimeout: 120_000 });
  app.server.headersTimeout = 15_000;
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy':
        req.routeOptions.url === '/account/*'
          ? "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; " +
            "connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
          : "base-uri 'none'; object-src 'none'; frame-ancestors 'none'",
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    if (
      req.headers.host !== origin.host ||
      ((req.headers.origin !== undefined || !['GET', 'HEAD'].includes(req.method)) &&
        req.headers.origin !== origin.origin)
    )
      return reply.code(403).send({ error: 'Use the configured application origin.' });
  });
  app.setErrorHandler((error, req, reply) => {
    const code = (error as { statusCode?: number }).statusCode || 500;
    if (code >= 500) console.error('Request failed', req.routeOptions.url, (error as Error).name);
    return reply
      .code(code)
      .send({ error: code >= 500 ? 'Service unavailable. Please try again.' : 'Invalid request.' });
  });
  let disconnect: ReturnType<typeof desktops>;
  const workspaces = await lifecycle(pool, perform, (id) => disconnect?.(id));
  const ready = async (id: string) => (await workspaces.state(id)) === 'running';
  disconnect = desktops(app, pool, origin, ready);
  const notify = await registerPush(app, pool, origin.origin, ready);
  app.get('/push-worker.js', async (_req, reply) =>
    reply.sendFile('push-worker.js', resolve(root, 'Web/platform')),
  );
  const review = registerConnections(app, pool, origin.origin, ready);
  if (process.env.VECTOR_WORKER_CONTROL === '1') {
    const control = permissionServer(
      async (id) => {
        const result = await pool.query(
          `SELECT 1 FROM workspaces w JOIN users u ON u.id=w.user_id
         WHERE u.id=$1 AND u.role='user' AND u.status='active' AND w.enabled AND w.state='running'`,
          [id],
        );
        return result.rowCount === 1 && !disconnect.occupied(id);
      },
      review,
      notify,
    );
    app.addHook('onReady', async () => {
      control.listen(3101, '0.0.0.0');
      await once(control, 'listening');
    });
    app.addHook('preClose', async () => {
      if (control.listening) await new Promise<void>((done) => control.close(() => done()));
    });
  }
  app.addHook('onClose', async () => workspaces.close());
  app.addHook('onResponse', async (req, reply) => {
    if (reply.statusCode >= 300) return;
    if (req.routeOptions.url === '/api/v1/auth/accept') await workspaces.scan();
    if (req.routeOptions.url?.startsWith('/api/v1/auth/') && req.method === 'POST' && req.headers.cookie)
      disconnect(undefined, req.headers.cookie);
  });
  await registerAuth(app, pool);
  app.get('/healthz', async () => {
    await pool.query('SELECT 1');
    return { ok: true };
  });
  app.register(staticFiles, {
    prefix: '/account/',
    root: resolve(root, 'Web/platform'),
    cacheControl: false,
  });
  for (const location of ['vendor', 'assets', 'icons'])
    app.register(staticFiles, {
      prefix: '/' + location + '/',
      root: resolve(web, location),
      decorateReply: false,
      cacheControl: false,
    });
  for (const file of [
    'australia.js',
    'australia.css',
    'linux-layout.css',
    'theme.css',
    'familjen-grotesk.woff2',
    'Familjen-OFL.txt',
    'inventory-polish.css',
    'day-shell.css',
    'day-content.css',
    'today.css',
  ])
    app.get('/' + file, async (_req, reply) => reply.sendFile(file, web));
  app.get('/linux.js', async (_req, reply) => reply.sendFile('linux.js', web));
  app.get('/polish.css', async (_req, reply) => reply.sendFile('polish.css', web));
  app.register(staticFiles, {
    prefix: '/desktop/',
    root: resolve(root, 'build/novnc'),
    decorateReply: false,
    allowedPath: (name) => /^\/?(core|vendor)\//.test(name),
    cacheControl: false,
  });
  app.get('/', async (req, reply) => {
    const user = await currentUser(pool, req.headers.cookie);
    if (!user || user.role !== 'user' || !(await ready(user.id))) return reply.redirect('/account/');
    const inject =
      '<script>window.VECTOR_PLATFORM=true;window.VECTOR_WORKSPACE_ID=' +
      JSON.stringify(user.id) +
      '</script>';
    return reply
      .type('text/html')
      .send(
        html
          .replace(
            '<head>',
            '<head><link rel="apple-touch-icon" href="/account/app-192.png" /><link rel="manifest" href="/account/manifest.webmanifest" />',
          )
          .replace('<script src="linux.js">', inject + '<script src="linux.js">'),
      );
  });
  app.get('/api/v1/admin/users', async (req, reply) => {
    const user = await currentUser(pool, req.headers.cookie);
    if (user?.role !== 'admin')
      return reply.code(user ? 403 : 401).send({ error: 'Administrator required.' });
    const { rows } = await pool.query(`SELECT u.id,u.email,u.status,coalesce(w.state,'starting') AS state
      FROM users u LEFT JOIN workspaces w ON w.user_id=u.id WHERE u.role='user' ORDER BY u.created_at DESC`);
    return { users: rows };
  });
  app.post<{ Params: { id: string; action: string } }>(
    '/api/v1/admin/users/:id/:action',
    async (req, reply) => {
      const user = await currentUser(pool, req.headers.cookie);
      if (user?.role !== 'admin')
        return reply.code(user ? 403 : 401).send({ error: 'Administrator required.' });
      if (!(await workspaces.change(user.id, req.params.id, req.params.action)))
        return reply.code(409).send({ error: 'This account cannot make that transition.' });
      return reply.code(202).send({ ok: true });
    },
  );
  app.get('/api/v1/workspace', async (req, reply) => {
    const user = await currentUser(pool, req.headers.cookie);
    if (user?.role !== 'user')
      return reply.code(user ? 403 : 401).send({ error: 'Member sign-in required.' });
    return { id: user.id, state: await workspaces.state(user.id) };
  });
  app.post('/api/v1/workspace/retry', async (req, reply) => {
    const user = await currentUser(pool, req.headers.cookie);
    if (user?.role !== 'user')
      return reply.code(user ? 403 : 401).send({ error: 'Member sign-in required.' });
    if (!(await workspaces.change(user.id, user.id, 'retry')))
      return reply.code(409).send({ error: 'Contact your administrator.' });
    return reply.code(202).send({ state: 'starting' });
  });
  // Reject large imports before parsing. Repeat after upload to honour revocation.
  async function bridgeMember(req: FastifyRequest, reply: FastifyReply) {
    const user = await currentUser(pool, req.headers.cookie);
    if (!user) {
      reply.code(401).send({ error: 'Sign in to continue.' });
    } else if (user.role !== 'user' || req.headers['x-vector-workspace'] !== user.id) {
      reply.code(403).send({ error: 'Workspace changed. Sign in again.' });
    } else if (!(await ready(user.id))) {
      reply.code(409).send({ error: 'Workspace unavailable.' });
    } else {
      return user;
    }
  }
  const bridgeOptions = {
    bodyLimit: 64 * 1024 * 1024 + 1024,
    async onRequest(req: FastifyRequest, reply: FastifyReply) {
      if (!(await bridgeMember(req, reply))) return reply;
    },
  };
  app.post('/api/v1/bridge', bridgeOptions, async (req, reply) => {
    // The workspace header detects stale tabs. Only the session selects the destination.
    const user = await bridgeMember(req, reply);
    if (!user) return reply;
    const { request } = await import('node:http');
    // The workspace API is on an internal network. Only the gateway can reach
    // the operator's routing service. Get the authenticated owner's saved origin.
    const body = req.body as { method?: string; id?: string; args?: Record<string, unknown> } | null;
    const routed =
      body?.method === 'australia' &&
      body.args?.action === 'estimate' &&
      body.args.destinationId !== undefined;
    const content = Buffer.from(JSON.stringify(routed ? { ...body, args: { action: 'status' } } : req.body));
    const response = await new Promise<{ status: number; data: Buffer }>((resolve, reject) => {
      const proxy = request(
        {
          hostname: 'api-' + user.id,
          port: 3000,
          path: '/api/v1/bridge',
          method: 'POST',
          headers: {
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
            'content-type': 'application/json',
            'content-length': content.length,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (part) => chunks.push(part));
          res.on('error', reject);
          res.on('end', () => resolve({ status: res.statusCode || 502, data: Buffer.concat(chunks) }));
        },
      );
      proxy.on('error', reject);
      proxy.setTimeout(15000, () => proxy.destroy(new Error('Workspace timeout')));
      proxy.end(content);
    });
    if (routed && response.status === 200 && body?.args) {
      const { value } = JSON.parse(response.data.toString());
      try {
        return { id: body.id, ok: true, value: await estimateDeal(body.args, value.place) };
      } catch {
        return reply.code(400).send({
          id: body.id,
          ok: false,
          error:
            'Check your saved home and destination. Where map points are missing or identical, enter driving distances manually.',
        });
      }
    }
    return reply.code(response.status).type('application/json').send(response.data);
  });
  return app;
}

if (import.meta.main) {
  const pool = await openDatabase();
  const app = await gateway(pool);
  app.addHook('onClose', async () => pool.end());
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close());
  await app.listen({ host: process.env.HOST || '127.0.0.1', port: 3100 });
}
