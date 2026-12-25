import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openWorkspace } from '../../apps/api/store.ts';
test('backup uses private files, retains complete content and limits rotation', () => {
  const root = mkdtempSync(join(tmpdir(), 'vector-backup-'));
  const db = openWorkspace(root);
  try {
    db.save('{"sample":true}', 0);
    const dir = join(root, 'Backups');
    mkdirSync(dir);
    const other = 'vector-0000.json';
    writeFileSync(join(dir, other), 'notes');
    for (let i = 0; i < 23; i++) assert.equal(readFileSync(db.backup(), 'utf8'), '{"sample":true}');
    assert.equal(readFileSync(join(dir, other), 'utf8'), 'notes');
    const files = readdirSync(dir).filter((n) => n !== other);
    assert.equal(files.length, 20);
    for (const name of files) {
      assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600);
      assert.equal(readFileSync(join(dir, name), 'utf8'), '{"sample":true}');
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('backup rejects a symlinked backups directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'vector-backup-')),
    outside = mkdtempSync(join(tmpdir(), 'vector-outside-'));
  const db = openWorkspace(root);
  try {
    symlinkSync(outside, join(root, 'Backups'), 'dir');
    assert.throws(() => db.backup(), /real directory/);
    assert.deepEqual(readdirSync(outside), []);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
