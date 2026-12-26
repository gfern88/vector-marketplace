import fastify from 'fastify';
import staticFiles from '@fastify/static';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { australianWorkspace } from './australia.ts';
import { createWorker } from './worker.ts';
import { browserRequest, searchMarketplace, startBrowserBridge } from './browser.ts';
import { openWorkspace, StaleWorkspaceError } from './store.ts';

const loopbacks = ['127.0.0.1', 'localhost', '[::1]'];
const bridgePath = '/api/v1/bridge';
const webRoot = resolve(import.meta.dirname, '../../build/linux/web');
const maxSnapshotBytes = 32 * 1024 * 1024;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isSnapshot(value: unknown): value is string {
  if (typeof value !== 'string' || Buffer.byteLength(value) > maxSnapshotBytes) return false;
  try {
    return record(JSON.parse(value));
  } catch {
    return false;
  }
}

function errorEnvelope(id: string, error: string) {
  return { id, ok: false, error };
}

export function workspacePermission(id: string, gateway: string) {
  if (!/^[a-f0-9-]{36}$/.test(id) || !/^[a-z0-9-]+-gateway$/.test(gateway))
    throw new Error('Invalid workspace control configuration');
  return async () => {
    try {
      const response = await fetch('http://' + gateway + ':3101/' + id, {
        signal: AbortSignal.timeout(2500),
        redirect: 'error',
      });
      return response.status === 204;
    } catch {
      return false;
    }
  };
}

export function createApp({
  port = 3000,
  directory = resolve(process.env.VECTOR_DATA_DIR || join(homedir(), '.local/share/vector')),
  staticRoot = webRoot,
  permitted = undefined as undefined | (() => Promise<boolean>),
} = {}) {
  const allowedHosts = new Set(loopbacks.map((host) => (port === 80 ? host : `${host}:${port}`)));
  const app = fastify({ bodyLimit: maxSnapshotBytes * 2 + 1024, trustProxy: false });
  const workspace = openWorkspace(directory);
  const au = australianWorkspace(workspace.database);
  const worker = permitted
    ? createWorker(
        workspace.database,
        (query, area, enhanced) =>
          area ? searchMarketplace(query, area, enhanced) : Promise.resolve({ state: 'failed' }),
        permitted,
        au.area,
        process.env.VECTOR_WORKSPACE
          ? async (requestId, titles, details) => {
              const response = await fetch(
                'http://' + process.env.VECTOR_GATEWAY + ':3101/' + process.env.VECTOR_WORKSPACE,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ requestId, titles, details }),
                  redirect: 'error',
                  signal: AbortSignal.timeout(75000),
                },
              );
              if (!response.ok) throw Error('Review unavailable');
              return response.json();
            }
          : undefined,
        process.env.VECTOR_WORKSPACE
          ? async (alert) => {
              await fetch('http://' + process.env.VECTOR_GATEWAY + ':3101/' + process.env.VECTOR_WORKSPACE, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ alert }),
                redirect: 'error',
                signal: AbortSignal.timeout(15000),
              });
            }
          : undefined,
      )
    : undefined;
  app.addHook('onReady', async () => worker?.start());
  app.addHook('onClose', async () => {
    await worker?.close();
    workspace.close();
  });
  if (worker)
    app.post('/internal/takeover', async (_req, reply) => {
      await worker.takeover();
      return reply.code(204).send();
    });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    const host = request.headers.host;
    if (typeof host !== 'string' || !allowedHosts.has(host)) {
      return reply.code(403).send(errorEnvelope('', 'Use the loopback address to access Marketplace AI.'));
    }
    const origin = request.headers.origin;
    const sameOrigin = origin === `http://${host}`;
    if ((origin !== undefined && !sameOrigin) || (request.method === 'POST' && !sameOrigin)) {
      return reply.code(403).send(errorEnvelope('', 'A same-origin request is required.'));
    }
  });
  app.setErrorHandler((error, request, reply) => {
    const body = request.body;
    const id = record(body) && typeof body.id === 'string' && body.id.length <= 120 ? body.id : '';
    if (error instanceof StaleWorkspaceError) {
      return reply.code(409).send(errorEnvelope(id, error.message));
    }
    const status = record(error) && typeof error.statusCode === 'number' ? error.statusCode : 500;
    const message = status >= 500 ? 'Marketplace AI could not complete the request.' : 'Invalid request.';
    return reply.code(status).send(errorEnvelope(id, message));
  });

  app.get('/healthz', async () => ({ ok: true }));
  app.post(bridgePath, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const body = request.body;
    if (
      !record(body) ||
      typeof body.id !== 'string' ||
      !body.id ||
      body.id.length > 120 ||
      typeof body.method !== 'string' ||
      !record(body.args)
    ) {
      return reply.code(400).send(errorEnvelope('', 'A request id, method, and arguments are required.'));
    }
    const { id, method, args, revision } = body;
    const result = (value: unknown, revision?: number) => ({ id, ok: true, value, revision });
    const invalid = (message: string) => reply.code(400).send(errorEnvelope(id, message));

    switch (method) {
      case 'australia': {
        try {
          return result(await au.command(args));
        } catch (error) {
          return invalid(
            error instanceof Error && error.constructor === Error
              ? error.message
              : 'Check the location and costs.',
          );
        }
      }
      case 'worker': {
        if (!worker || !permitted)
          return reply.code(403).send(errorEnvelope(id, 'Platform workspace required.'));
        if (args.action === 'summary') return result({ ...worker.summary(), areaReady: Boolean(au.area()) });
        if (args.action === 'enqueue' && !au.area())
          return invalid('Save a search locality and radius in Location & costs first.');
        if (args.action === 'resume' && !(await permitted()))
          return invalid('Close all workspace desktop views and check connectivity before resuming.');
        try {
          return result({ ...worker.command(args), ...au.status() });
        } catch {
          return invalid(
            args.repeatMinutes
              ? 'Check the start time, recurring permission and duplicate schedules.'
              : 'Check the search, permission and delay before trying again.',
          );
        }
      }
      case 'load': {
        const { state, revision } = workspace.load();
        const { settings } = au.status();
        return result(
          { state, dataPath: directory, ...('timezone' in settings ? { timezone: settings.timezone } : {}) },
          revision,
        );
      }
      case 'save': {
        if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
          return invalid('A valid workspace revision is required.');
        }
        if (!isSnapshot(args.state)) return invalid('Invalid workspace data.');
        return result({ saved: true }, workspace.save(args.state, revision));
      }
      case 'backup':
        return result({ path: workspace.backup() });
      case 'export':
        if (!isSnapshot(args.text)) return invalid('Nothing to export.');
        return result({ saved: true, text: args.text });
      case 'attention':
        return result({ badgeUpdated: false });
      case 'notify':
        return result({ scheduled: false });
      case 'showData':
        return result({ opened: false, dataPath: directory });
      case 'runtimeStatus':
        return result({ Codex: false, 'Claude Code': false });
      case 'chromeStatus':
        return result(await browserRequest('status', {}));
      default:
        return reply.code(503).send(errorEnvelope(id, 'This command is unavailable in the Linux preview.'));
    }
  });

  app.register(staticFiles, { root: staticRoot, dotfiles: 'deny', cacheControl: false });
  return app;
}

async function main() {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '127.0.0.1';
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Set PORT to a valid HTTP port.');
  if (!['127.0.0.1', 'localhost', '::1', '0.0.0.0'].includes(host))
    throw new Error('Invalid listen address.');
  const permitted = process.env.VECTOR_WORKSPACE
    ? workspacePermission(process.env.VECTOR_WORKSPACE, process.env.VECTOR_GATEWAY || '')
    : undefined;
  // Acquire the exclusive workspace socket before recovering interrupted jobs.
  if (permitted && !process.env.VECTOR_SOCKET) throw new Error('Workspace socket required');
  const stopBrowserBridge = await startBrowserBridge();
  let app: ReturnType<typeof createApp>;
  try {
    app = createApp({ port, permitted });
  } catch (error) {
    await stopBrowserBridge();
    throw error;
  }
  try {
    app.addHook('onClose', stopBrowserBridge);
    const close = () => {
      void app.close();
    };
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    const address = await app.listen({ port, host });
    console.log(`Marketplace AI preview listening at ${address}`);
  } catch (error) {
    await app.close();
    throw error;
  }
}

if (import.meta.main) {
  main().catch(() => {
    console.error(
      'Marketplace AI preview could not start. Check its bind address, port, and workspace directory.',
    );
    process.exitCode = 1;
  });
}
