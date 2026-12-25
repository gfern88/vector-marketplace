import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { argon2id, hash, verify } from 'argon2';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { inTransaction, isUniqueViolation } from './db.ts';

export type User = {
  id: string;
  email: string;
  role: 'admin' | 'user';
  status: 'active' | 'suspended' | 'archived';
};

type Invitation = {
  id: string;
  email: string;
  createdAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
};

const sessionName = 'vector_session';
const sessionSeconds = 12 * 60 * 60;
const rateWindowSeconds = 15 * 60;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invitationColumns = `id, email, created_at AS "createdAt", expires_at AS "expiresAt",
  accepted_at AS "acceptedAt", revoked_at AS "revokedAt"`;

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 254) return null;
  const email = value.trim().toLowerCase();
  return /^[\x21-\x7e]+$/.test(email) && /^[^@]+@[^@]+\.[^@]+$/.test(email) ? email : null;
}

function validPassword(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 1024;
}

export function validNewPassword(value: unknown): value is string {
  return validPassword(value) && Array.from(value).length >= 12;
}

export function hashPassword(password: string): Promise<string> {
  return hash(password, { type: argon2id, memoryCost: 65_536, timeCost: 3, parallelism: 1 });
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function newToken(): string {
  return randomBytes(32).toString('base64url');
}

function sessionToken(header?: string): string | null {
  const matches = header?.split(';')
    .map(cookie => cookie.trim())
    .filter(cookie => cookie.startsWith(sessionName + '='));
  if (matches?.length !== 1) return null;
  const token = matches[0].slice(sessionName.length + 1);
  return tokenPattern.test(token) ? token : null;
}

function sessionCookie(reply: FastifyReply, token: string, maxAge = sessionSeconds) {
  const secure = process.env.PUBLIC_ORIGIN?.startsWith('https://') ? '; Secure' : '';
  reply.header('Set-Cookie', `${sessionName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`);
}

async function createSession(client: PoolClient, userId: string, existingToken: string | null): Promise<string> {
  if (existingToken) await client.query('DELETE FROM sessions WHERE token_hash = $1', [digest(existingToken)]);
  const token = newToken();
  await client.query(`
    INSERT INTO sessions(token_hash, user_id, expires_at)
    VALUES ($1, $2, now() + $3 * interval '1 second')
  `, [digest(token), userId, sessionSeconds]);
  return token;
}

export async function currentUser(pool: Pool, cookieHeader?: string): Promise<User | null> {
  const token = sessionToken(cookieHeader);
  if (!token) return null;
  const { rows } = await pool.query<User>(`
    SELECT u.id, u.email, u.role, u.status
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = $1 AND s.expires_at > now() AND u.status = 'active'
  `, [digest(token)]);
  return rows[0] ?? null;
}

async function requireAdmin(pool: Pool, reply: FastifyReply, cookieHeader?: string): Promise<User | null> {
  const user = await currentUser(pool, cookieHeader);
  if (!user) {
    reply.code(401).send({ error: 'Sign in to continue.' });
    return null;
  }
  if (user.role !== 'admin') {
    reply.code(403).send({ error: 'Admin access is required.' });
    return null;
  }
  return user;
}

function bodyFields(body: unknown): Record<string, unknown> {
  if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  return {};
}

async function lockInvitationEmail(client: PoolClient, email: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [email]);
}

async function takeRateSlot(pool: Pool, key: string, limit: number): Promise<boolean> {
  const result = await pool.query(`
    INSERT INTO auth_rate_limits(key, attempts, expires_at)
    VALUES ($1, 1, now() + $2 * interval '1 second')
    ON CONFLICT (key) DO UPDATE SET
      attempts = CASE WHEN auth_rate_limits.expires_at <= now() THEN 1 ELSE auth_rate_limits.attempts + 1 END,
      expires_at = CASE WHEN auth_rate_limits.expires_at <= now()
        THEN excluded.expires_at ELSE auth_rate_limits.expires_at END
    WHERE auth_rate_limits.expires_at <= now() OR auth_rate_limits.attempts < $3
  `, [digest(key), rateWindowSeconds, limit]);
  return result.rowCount === 1;
}

function rateLimited(reply: FastifyReply) {
  return reply.header('Retry-After', rateWindowSeconds).code(429).send({ error: 'Too many attempts. Try again later.' });
}

const routeOptions = {
  bodyLimit: 4096,
  onRequest: async (_request: unknown, reply: FastifyReply) => { reply.header('Cache-Control', 'no-store'); },
};

export async function registerAuth(app: FastifyInstance, pool: Pool) {
  const dummyPasswordHash = await hashPassword(newToken());
  let nextCleanup = 0;
  async function pruneExpiredAuthRecords() {
    const now = Date.now();
    if (now < nextCleanup) return;
    nextCleanup = now + 60 * 60 * 1000;
    try {
      await pool.query('DELETE FROM auth_rate_limits WHERE expires_at <= now()');
      await pool.query('DELETE FROM sessions WHERE expires_at <= now()');
    } catch (error) {
      nextCleanup = 0;
      throw error;
    }
  }

  app.post('/api/v1/auth/login', routeOptions, async (request, reply) => {
    await pruneExpiredAuthRecords();
    if (!await takeRateSlot(pool, `login:ip:${request.ip}`, 75)) return rateLimited(reply);
    const input = bodyFields(request.body);
    const email = normalizeEmail(input.email);
    if (!email || !validPassword(input.password)) {
      return reply.code(400).send({ error: 'Enter an email and password.' });
    }
    if (!await takeRateSlot(pool, `login:email-ip:${email}:${request.ip}`, 10) ||
        !await takeRateSlot(pool, `login:email:${email}`, 25)) return rateLimited(reply);
    const { rows } = await pool.query<User & { password_hash: string }>(
      'SELECT id, email, role, status, password_hash FROM users WHERE email = $1', [email],
    );
    const account = rows[0];
    const valid = await verify(account?.password_hash ?? dummyPasswordHash, input.password);
    const rejected = { error: 'The email or password is incorrect.' };
    if (!valid || !account || account.status !== 'active') return reply.code(401).send(rejected);

    const session = await inTransaction(pool, async client => {
      const { rows } = await client.query<User>(`
        SELECT id, email, role, status FROM users
        WHERE id = $1 AND status = 'active' AND password_hash = $2 FOR UPDATE
      `, [account.id, account.password_hash]);
      const user = rows[0];
      if (!user) return null;
      const token = await createSession(client, user.id, sessionToken(request.headers.cookie));
      return { user, token };
    });
    if (!session) return reply.code(401).send(rejected);
    sessionCookie(reply, session.token);
    return { user: session.user };
  });

  app.post('/api/v1/auth/invitation', routeOptions, async (request, reply) => {
    await pruneExpiredAuthRecords();
    if (!await takeRateSlot(pool, `invitation:ip:${request.ip}`, 20)) return rateLimited(reply);
    const unavailable = { error: 'This invitation is unavailable. Ask an admin for a new invitation.' };
    const { token } = bodyFields(request.body);
    if (typeof token !== 'string' || !tokenPattern.test(token)) return reply.code(404).send(unavailable);
    const { rows: [pending] } = await pool.query<{ email: string }>(`
      SELECT email FROM invitations WHERE token_hash=$1 AND accepted_at IS NULL
        AND revoked_at IS NULL AND expires_at > now()
    `, [digest(token)]);
    if (!pending) return reply.code(404).send(unavailable);
    const [local, domain] = pending.email.split('@');
    return { maskedEmail: `${local[0]}•••@${domain[0]}•••` };
  });

  app.post('/api/v1/auth/accept', routeOptions, async (request, reply) => {
    await pruneExpiredAuthRecords();
    if (!await takeRateSlot(pool, `accept:ip:${request.ip}`, 25)) return rateLimited(reply);
    const { token, password } = bodyFields(request.body);
    if (typeof token !== 'string' || !tokenPattern.test(token) || !validNewPassword(password)) {
      return reply.code(400).send({ error: 'Enter a valid invitation and a password of at least 12 characters.' });
    }

    const tokenHash = digest(token);
    const pending = await pool.query<{ email: string }>(`
      SELECT email FROM invitations WHERE token_hash = $1 AND accepted_at IS NULL
        AND revoked_at IS NULL AND expires_at > now()
    `, [tokenHash]);
    const unavailable = { error: 'This invitation is unavailable. Ask an admin for a new invitation.' };
    const email = pending.rows[0]?.email;
    if (!email) return reply.code(404).send(unavailable);
    const passwordHash = await hashPassword(password);
    try {
      const session = await inTransaction(pool, async client => {
        await lockInvitationEmail(client, email);
        const invite = await client.query<{ email: string }>(`
          UPDATE invitations SET accepted_at = now()
          WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp()
          RETURNING email
        `, [tokenHash]);
        if (!invite.rows[0]) return null;
        const { rows } = await client.query<User>(`
          INSERT INTO users(id, email, password_hash, role, status)
          VALUES ($1, $2, $3, 'user', 'active') RETURNING id, email, role, status
        `, [randomUUID(), invite.rows[0].email, passwordHash]);
        const user = rows[0];
        const token = await createSession(client, user.id, sessionToken(request.headers.cookie));
        return { user, token };
      });
      if (!session) return reply.code(404).send(unavailable);
      sessionCookie(reply, session.token);
      return { user: session.user };
    } catch (error) {
      if (isUniqueViolation(error)) return reply.code(409).send(unavailable);
      throw error;
    }
  });

  app.post('/api/v1/auth/logout', routeOptions, async (request, reply) => {
    const token = sessionToken(request.headers.cookie);
    if (token) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [digest(token)]);
    sessionCookie(reply, '', 0);
    return { ok: true };
  });

  app.get('/api/v1/auth/me', routeOptions, async (request, reply) => {
    const user = await currentUser(pool, request.headers.cookie);
    if (!user) return reply.code(401).send({ error: 'Sign in to continue.' });
    return { user };
  });

  app.post('/api/v1/admin/invitations', routeOptions, async (request, reply) => {
    const admin = await requireAdmin(pool, reply, request.headers.cookie);
    if (!admin) return;
    const email = normalizeEmail(bodyFields(request.body).email);
    if (!email) return reply.code(400).send({ error: 'Enter a valid email address.' });
    const conflict = { error: 'An account or a pending invitation already exists for this email.' };
    const token = newToken();
    try {
      const invitation = await inTransaction(pool, async client => {
        await lockInvitationEmail(client, email);
        const existing = await client.query('SELECT 1 FROM users WHERE email = $1', [email]);
        if (existing.rowCount) return null;
        await client.query(`
          UPDATE invitations SET revoked_at = now()
          WHERE email = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at <= now()
        `, [email]);
        const { rows } = await client.query<Invitation>(`
          INSERT INTO invitations(id, email, token_hash, created_by, expires_at)
          VALUES ($1, $2, $3, $4, now() + interval '48 hours')
          RETURNING ${invitationColumns}
        `, [randomUUID(), email, digest(token), admin.id]);
        return rows[0];
      });
      if (!invitation) return reply.code(409).send(conflict);
      return reply.code(201).send({ ...invitation, token });
    } catch (error) {
      if (isUniqueViolation(error)) return reply.code(409).send(conflict);
      throw error;
    }
  });

  app.get('/api/v1/admin/invitations', routeOptions, async (request, reply) => {
    if (!await requireAdmin(pool, reply, request.headers.cookie)) return;
    const { rows } = await pool.query<Invitation>(`
      SELECT ${invitationColumns} FROM invitations ORDER BY created_at DESC, id DESC
    `);
    return { invitations: rows };
  });

  app.delete<{ Params: { id: string } }>('/api/v1/admin/invitations/:id', routeOptions, async (request, reply) => {
    if (!await requireAdmin(pool, reply, request.headers.cookie)) return;
    const { id } = request.params;
    if (!uuidPattern.test(id)) return reply.code(400).send({ error: 'Invalid invitation ID.' });
    const updated = await pool.query(`
      UPDATE invitations SET revoked_at = COALESCE(revoked_at, now())
      WHERE id = $1 AND accepted_at IS NULL
    `, [id]);
    if (!updated.rowCount) return reply.code(404).send({ error: 'No pending invitation has this ID.' });
    return { ok: true };
  });
}
