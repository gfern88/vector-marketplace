import test from 'node:test';
import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

test(
  'offline recorder requires opt-in, saves only categorical observations and refuses replacement',
  { timeout: 10000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'synthetic-observations-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'fixture.json');
    async function record(start: string) {
      const proc = spawn(process.execPath, ['scripts/supervised-find-only.mjs', '--run', '--output', path]);
      t.after(() => {
        if (proc.exitCode === null) proc.kill();
      });
      let line = '',
        answer = start;
      proc.stdout.setEncoding('utf8').on('data', (chunk) => {
        line += chunk;
        if (line.endsWith('[y/n/skip]: ')) {
          proc.stdin.write(answer + '\n');
          line = '';
          answer = 'skip';
        }
      });
      return (await once(proc, 'close'))[0];
    }
    assert.equal(await record('n'), 1);
    assert.equal(existsSync(path), false);
    assert.equal(await record('y'), 0);
    const original = readFileSync(path, 'utf8'),
      data = JSON.parse(original);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(data.checks.search_completed, 'not_observed');
    assert.ok(Object.values(data.checks).every((v) => ['yes', 'no', 'not_observed'].includes(String(v))));
    assert.equal(await record('y'), 1);
    assert.equal(readFileSync(path, 'utf8'), original);
  },
);
