import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../ci-rust.sh', import.meta.url));

/** A runner: a Homebrew-like folder with its own rustc and cargo first on PATH, and a rustup home whose proxies answer with `rustup`. */
function runner({ brew = '1.98.1', rustup = '1.93.1' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wywo-ci-rust-'));
  const bin = (dir, name, body) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  const brewBin = join(root, 'brew/bin');
  const cargoHome = join(root, 'cargo');
  if (brew) for (const t of ['rustc', 'cargo']) bin(brewBin, t, `echo "${t} ${brew} (abc 2026-09-01) (Homebrew)"`);
  for (const t of ['rustc', 'cargo']) bin(join(cargoHome, 'bin'), t, `echo "${t} \${RUSTUP_TOOLCHAIN:-none} (def 2026-02-11)"`);
  bin(join(cargoHome, 'bin'), 'rustup', `echo "rustup $*" >> "${root}/rustup.log"`);
  if (rustup !== '1.93.1') for (const t of ['rustc', 'cargo']) bin(join(cargoHome, 'bin'), t, `echo "${t} ${rustup} (def 2026-02-11)"`);
  writeFileSync(join(root, 'env'), '');
  writeFileSync(join(root, 'path'), '');
  const run = (...args) =>
    spawnSync('sh', [script, ...args], {
      encoding: 'utf8',
      env: { PATH: `${brewBin}:/usr/bin:/bin:${join(cargoHome, 'bin')}`, HOME: root, CARGO_HOME: cargoHome, GITHUB_ENV: join(root, 'env'), GITHUB_PATH: join(root, 'path') },
    });
  const read = (f) => readFileSync(join(root, f), 'utf8');
  return { run, read, cargoHome };
}

test('rustup goes first on PATH even behind a Homebrew Rust, so the pinned toolchain is the one the job builds with', () => {
  const r = runner();
  const res = r.run('1.93.1', '--target', 'x86_64-apple-darwin', '--target', 'aarch64-apple-darwin', '--component', 'llvm-tools');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /rustc 1\.93\.1/);
  assert.equal(r.read('path').trim(), join(r.cargoHome, 'bin'));
  assert.match(r.read('env'), /^RUSTUP_TOOLCHAIN=1\.93\.1$/m);
  const log = r.read('rustup.log');
  assert.match(log, /toolchain install 1\.93\.1 --profile minimal --no-self-update/);
  assert.match(log, /component add --toolchain 1\.93\.1 llvm-tools/);
  assert.match(log, /target add --toolchain 1\.93\.1 x86_64-apple-darwin aarch64-apple-darwin/);
});

test('the step fails, naming the compiler it found, when rustc is not the pinned version', () => {
  const r = runner({ rustup: '1.98.1' });
  const res = r.run('1.93.1');
  assert.equal(res.status, 1);
  assert.match(res.stdout + res.stderr, /rustc is "rustc 1\.98\.1[^"]*" from .*, not 1\.93\.1/);
});

test('with no Homebrew Rust, as on GitHub-hosted runners, it pins the same way', () => {
  const r = runner({ brew: null });
  const res = r.run('1.93.1');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /rustc 1\.93\.1/);
});
