import { randomUUID } from 'node:crypto';
import {
  constants,
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class StaleWorkspaceError extends Error {}

export function openWorkspace(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(join(directory, 'vector.sqlite'));
  try {
    database.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS documents(
        key TEXT PRIMARY KEY, value TEXT NOT NULL, updated TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS workspace_revision(
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1), revision INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO workspace_revision VALUES(1, 0);
    `);
  } catch (error) {
    database.close();
    throw error;
  }

  const read = database.prepare(`
    SELECT COALESCE((SELECT value FROM documents WHERE key = 'workspace'), '') AS state, revision
    FROM workspace_revision WHERE singleton = 1
  `);
  const advance = database.prepare(`
    UPDATE workspace_revision SET revision = revision + 1 WHERE singleton = 1 AND revision = ?
  `);
  const update = database.prepare(`
    INSERT INTO documents(key, value) VALUES('workspace', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated = CURRENT_TIMESTAMP
  `);

  function load() {
    const { state, revision } = read.get() as { state: string; revision: number };
    return { state, revision };
  }

  function save(state: string, revision: number) {
    database.exec('BEGIN IMMEDIATE');
    try {
      if (!advance.run(revision).changes) {
        throw new StaleWorkspaceError('The workspace changed. Reload before saving again.');
      }
      update.run(state);
      database.exec('COMMIT');
      return revision + 1;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  function backup() {
    const backups = join(directory, 'Backups');
    mkdirSync(backups, { mode: 0o700, recursive: true });
    const info = lstatSync(backups);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error('Backup directory must be a real directory.');
    const dirfd = openSync(backups, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const folder = process.platform === 'linux' ? `/proc/self/fd/${dirfd}` : backups;
      const stamp = new Date().toISOString().replaceAll(':', '-');
      const name = `vector-${stamp}-${randomUUID()}.json`;
      const temporary = join(folder, name + '.tmp');
      const fd = openSync(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        try {
          writeFileSync(fd, load().state || '{}');
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        linkSync(temporary, join(folder, name));
      } finally {
        rmSync(temporary, { force: true });
      }
      fsyncSync(dirfd);
      const pattern =
        /^vector-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/;
      const previous = readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name !== name && pattern.test(entry.name))
        .map((entry) => entry.name)
        .sort()
        .reverse();
      for (const old of previous.slice(19)) rmSync(join(folder, old), { force: true });
      return join(backups, name);
    } finally {
      closeSync(dirfd);
    }
  }

  return { database, load, save, backup, close: () => database.close() };
}
