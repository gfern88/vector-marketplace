import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { createHash } from 'node:crypto';
import { generateVAPIDKeys, sendNotification, type PushSubscription } from 'web-push';
import { currentUser } from './auth.ts';
import { credentialStore } from './connections.ts';

export function pushTarget(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  const url = URL.parse(value);
  return (
    !!url &&
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.hash &&
    /^(?:fcm\.googleapis\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|updates\.push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*notify\.windows\.com)$/.test(
      url.hostname,
    )
  );
}
export type Alert = { fresh: number; drops: number };
export async function registerPush(
  app: FastifyInstance,
  pool: Pool,
  origin: string,
  ready: (id: string) => Promise<boolean>,
  send = sendNotification,
) {
  if (!process.env.VECTOR_CONNECTION_KEY) return;
  const vault = credentialStore(process.env.VECTOR_CONNECTION_KEY);
  await pool.query(`
 CREATE TABLE IF NOT EXISTS push_identity(singleton boolean PRIMARY KEY CHECK(singleton),ciphertext text NOT NULL);
 CREATE TABLE IF NOT EXISTS push_devices(device text PRIMARY KEY,owner uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,ciphertext text NOT NULL, tested_at timestamptz);`);
  await pool.query('INSERT INTO push_identity VALUES (true,$1) ON CONFLICT DO NOTHING', [
    vault.seal('web-push', JSON.stringify(generateVAPIDKeys())),
  ]);
  const keys = JSON.parse(
    vault.open('web-push', (await pool.query('SELECT ciphertext FROM push_identity')).rows[0].ciphertext),
  );
  async function deliver(id: string, device: string, ciphertext: string, alert?: Alert) {
    try {
      const subscription: PushSubscription = JSON.parse(vault.open('push:' + id + ':' + device, ciphertext));
      if (!pushTarget(subscription.endpoint)) return false;
      await send(subscription, JSON.stringify(alert || { test: true }), {
        vapidDetails: { ...keys, subject: origin },
        TTL: 3600,
        timeout: 12000,
      });
      return true;
    } catch (e) {
      if ([404, 410].includes((e as { statusCode: number }).statusCode))
        await pool.query('DELETE FROM push_devices WHERE device=$1 AND owner=$2', [device, id]);
      return false;
    }
  }
  app.post('/api/v1/alerts', { bodyLimit: 5000 }, async (req, reply) => {
    const user = await currentUser(pool, req.headers.cookie);
    if (
      !user ||
      user.role !== 'user' ||
      req.headers['x-vector-workspace'] !== user.id ||
      !(await ready(user.id))
    )
      return reply.code(403).send({ error: 'Open a running workspace.' });
    const { action, endpoint, subscription } = (req.body || {}) as {
      action: string;
      endpoint: string;
      subscription?: PushSubscription;
    };
    const id = user.id;
    const device = createHash('sha256')
      .update(typeof endpoint === 'string' ? endpoint : '')
      .digest('hex');
    if (action === 'status') {
      const result = await pool.query('SELECT 1 FROM push_devices WHERE owner=$1 AND device=$2', [
        id,
        device,
      ]);
      return { publicKey: keys.publicKey, enabled: !!result.rowCount };
    }
    if (!pushTarget(endpoint)) return reply.code(400).send({ error: 'Unsupported push service.' });
    if (action === 'disable') {
      await pool.query('DELETE FROM push_devices WHERE owner=$1 AND device=$2', [id, device]);
      return { enabled: false };
    }
    if (action === 'enable' && subscription?.endpoint === endpoint) {
      const auth = subscription.keys?.auth,
        p256dh = subscription.keys?.p256dh;
      if (
        typeof auth === 'string' &&
        typeof p256dh === 'string' &&
        /^[\w-]{22}$/.test(auth) &&
        /^[\w-]{87}$/.test(p256dh)
      ) {
        const sealed = vault.seal(
          'push:' + id + ':' + device,
          JSON.stringify({ endpoint, keys: { auth, p256dh } }),
        );
        await pool.query(
          'INSERT INTO push_devices(device,owner,ciphertext) VALUES($1,$2,$3) ON CONFLICT(device) DO UPDATE SET owner=$2,ciphertext=$3',
          [device, id, sealed],
        );
        return { enabled: true };
      }
    }
    if (action === 'test') {
      const {
        rows: [row],
      } = await pool.query(
        "UPDATE push_devices SET tested_at=now() WHERE device=$1 AND owner=$2 AND (tested_at IS NULL OR tested_at<now()-interval '30 seconds') RETURNING ciphertext",
        [device, id],
      );
      if (!row)
        return reply
          .code(429)
          .send({ error: 'Check this device is enabled and wait 30 seconds between tests.' });
      if (await deliver(id, device, row.ciphertext)) return { ok: true };
      return reply.code(502).send({ error: 'Push service unavailable. Try enabling this device again.' });
    }
    return reply.code(400).send({ error: 'Invalid alert request.' });
  });
  return async (id: string, alert: Alert) => {
    const { rows } = await pool.query('SELECT device,ciphertext FROM push_devices WHERE owner=$1', [id]);
    await Promise.allSettled(rows.map((row) => deliver(id, row.device, row.ciphertext, alert)));
  };
}
