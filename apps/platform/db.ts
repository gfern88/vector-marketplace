import pg from 'pg';
import type { Pool, PoolClient } from 'pg';

export async function inTransaction<T>(pool: Pool, action: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const value = await action(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const authSchema = `
  CREATE TABLE users (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE CHECK (email = lower(email)),
    password_hash text NOT NULL,
    role text NOT NULL CHECK (role IN ('admin', 'user')),
    status text NOT NULL CHECK (status IN ('active', 'suspended', 'archived')),
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE INDEX sessions_expiration ON sessions(expires_at);
  CREATE TABLE invitations (
    id uuid PRIMARY KEY,
    email text NOT NULL CHECK (email = lower(email)),
    token_hash text NOT NULL UNIQUE,
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    accepted_at timestamptz,
    revoked_at timestamptz
  );
  CREATE UNIQUE INDEX invitations_pending_email
    ON invitations(email) WHERE accepted_at IS NULL AND revoked_at IS NULL;
  CREATE TABLE auth_rate_limits (
    key text PRIMARY KEY,
    attempts integer NOT NULL,
    expires_at timestamptz NOT NULL
  );
  CREATE INDEX auth_rate_limits_expiration ON auth_rate_limits(expires_at);
`;

export async function openDatabase(): Promise<Pool> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required.');
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5_000 });
  // An idle connection can drop while another request still uses the pool.
  pool.on('error', () => {
    console.error('An idle platform database connection closed unexpectedly.');
  });
  try {
    await inTransaction(pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(20261224, 1)');
      await client.query('CREATE TABLE IF NOT EXISTS platform_migrations (version integer PRIMARY KEY)');
      const version = await client.query('SELECT version FROM platform_migrations WHERE version = 1');
      if (version.rowCount === 0) {
        await client.query(authSchema);
        await client.query('INSERT INTO platform_migrations(version) VALUES (1)');
      }
      await client.query(`CREATE TABLE IF NOT EXISTS claude_cli_connections (
        user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, ciphertext text NOT NULL
      )`);
    });
    return pool;
  } catch (error) {
    await pool.end();
    throw error;
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}
