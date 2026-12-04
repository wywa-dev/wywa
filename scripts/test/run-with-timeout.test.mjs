import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('../run-with-timeout.sh', import.meta.url));

test('without GNU timeout, a command can finish or time out with its children', (t) => {
  const path = mkdtempSync(join(tmpdir(), 'wywo-timeout-path-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const perl = execFileSync('/bin/sh', ['-c', 'command -v perl'], { encoding: 'utf8' }).trim();
  symlinkSync(perl, join(path, 'perl'));

  const run = (seconds, command) => spawnSync('/bin/sh', [helper, seconds, '/bin/sh', '-c', command], {
    env: { ...process.env, PATH: path },
    encoding: 'utf8',
    timeout: 6000,
  });

  const finished = run('5', 'printf "finished\\n"');
  assert.equal(finished.status, 0, finished.stderr);
  assert.equal(finished.stdout, 'finished\n');
  assert.equal(run('5', 'exit 7').status, 7);

  const expired = run('1', 'printf "started\\n"; /bin/sleep 30; printf "finished\\n"');
  assert.ifError(expired.error);
  assert.equal(expired.status, 124, expired.stderr);
  assert.equal(expired.stdout, 'started\n');
});
