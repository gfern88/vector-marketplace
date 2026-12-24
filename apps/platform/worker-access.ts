import { lookup } from 'node:dns/promises';
import { createServer, request } from 'node:http';
import { validId } from './lifecycle.ts';

// This port is never published. Only the API on the matching private workspace
// network gets an affirmative answer. It never receives cookies or DB credentials.
export function permissionServer(allowed: (id: string) => Promise<boolean>) {
  return createServer(async (req, res) => {
    const id = req.url?.slice(1) || '';
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (
        req.method === 'GET' &&
        validId(id) &&
        !req.headers.origin &&
        (await lookup('api-' + id, { family: 4 })).address === req.socket.remoteAddress &&
        (await allowed(id))
      ) {
        res.writeHead(204).end();
        return;
      }
    } catch {
      /* Missing API, network or database means no dispatch. */
    }
    res.writeHead(403).end();
  });
}

// Do not grant desktop control until the worker has confirmed its durable
// pause and drained any already-authorised read. Fail closed on timeout.
export function takeOver(id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!validId(id)) return reject(new Error('Invalid workspace'));
    const req = request(
      {
        hostname: 'api-' + id,
        port: 3000,
        method: 'POST',
        path: '/internal/takeover',
        headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
        signal: AbortSignal.timeout(45000),
      },
      (res) => {
        res.resume();
        if (res.statusCode === 204) resolve();
        else reject(new Error('Worker not paused'));
      },
    );
    req.on('error', reject);
    req.end();
  });
}
