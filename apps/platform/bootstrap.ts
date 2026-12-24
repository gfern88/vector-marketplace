import { randomUUID } from 'node:crypto';
import { hashPassword, normalizeEmail, validNewPassword } from './auth.ts';
import { inTransaction, openDatabase } from './db.ts';
import type { Pool } from 'pg';

export async function createFirstAdmin(pool: Pool, emailInput: string, password: string): Promise<boolean> {
  const email = normalizeEmail(emailInput);
  if (!email || !validNewPassword(password)) throw new Error('Enter a valid email and a password of at least 12 characters.');
  const passwordHash = await hashPassword(password);
  return inTransaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock(20261224, 2)');
    const existing = await client.query("SELECT 1 FROM users WHERE role = 'admin' OR email = $1", [email]);
    if (existing.rowCount) return false;
    await client.query(`
      INSERT INTO users(id, email, password_hash, role, status)
      VALUES ($1, $2, $3, 'admin', 'active')
    `, [randomUUID(), email, passwordHash]);
    return true;
  });
}

async function main() {
  if (process.argv.length !== 3 || !normalizeEmail(process.argv[2])) {
    throw new Error('Provide the admin email as the sole argument and the password on stdin.');
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 1026) throw new Error('The password exceeds the supported length.');
    chunks.push(chunk);
  }
  const password = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  if (!validNewPassword(password)) throw new Error('Enter a password of at least 12 characters via stdin.');
  const pool = await openDatabase();
  try {
    const created = await createFirstAdmin(pool, process.argv[2], password);
    if (!created) throw new Error('Bootstrap requires an unused email and a database without an admin.');
    console.log('Created the first platform admin.');
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  main().catch((_error: unknown) => {
    console.error('Admin bootstrap failed. Check the database connection, email, password length, and whether an admin already exists.');
    process.exitCode = 1;
  });
}
