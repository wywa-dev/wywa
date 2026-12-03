import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../macos-links.sh', import.meta.url));
const mac = process.platform === 'darwin' && spawnSync('cc', ['--version']).status === 0;
const dir = mac ? mkdtempSync(join(tmpdir(), 'wywo-links-')) : '';
/** x86_64, so a 10.15 minimum holds on an Apple silicon Mac too, where arm64 starts at 11.0. */
const cc = (...args) => execFileSync('cc', ['-arch', 'x86_64', ...args], { cwd: dir, stdio: 'pipe' });
const check = (...args) => spawnSync('sh', [script, ...args], { encoding: 'utf8' });

if (mac) {
  writeFileSync(join(dir, 'main.c'), 'extern int lib(void);\nint main(void) { return lib(); }\n');
  writeFileSync(join(dir, 'cf.c'), '#include <CoreFoundation/CoreFoundation.h>\nint main(void) { return CFAbsoluteTimeGetCurrent() > 0 ? 0 : 1; }\n');
  writeFileSync(join(dir, 'lib.c'), 'int lib(void) { return 0; }\n');
  cc('-dynamiclib', 'lib.c', '-o', 'libswiftThing.dylib', '-install_name', '@rpath/libswiftThing.dylib');
  cc('-dynamiclib', 'lib.c', '-o', 'libthing.dylib', '-install_name', '@rpath/libthing.dylib');
  cc('cf.c', '-o', 'system', '-framework', 'CoreFoundation', '-mmacosx-version-min=10.15');
  cc('main.c', '-o', 'swift-no-rpath', '-L.', '-lswiftThing', '-mmacosx-version-min=10.15');
  cc('main.c', '-o', 'swift-rpath', '-L.', '-lswiftThing', '-Wl,-rpath,/usr/lib/swift', '-mmacosx-version-min=10.15');
  cc('main.c', '-o', 'other-rpath', '-L.', '-lthing', '-Wl,-rpath,/usr/lib/swift', '-mmacosx-version-min=10.15');
  cc('cf.c', '-o', 'too-new', '-framework', 'CoreFoundation', '-mmacosx-version-min=14.0');
}

test('a binary that loads only system libraries passes, with the macOS it needs', { skip: !mac && 'needs macOS and cc' }, () => {
  const r = check('--min', '10.15', join(dir, 'system'));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /macOS 10\.15 or later/);
});

test('an @rpath library with no LC_RPATH to find it fails, the cause of darwin-x64 wywo-render not loading', { skip: !mac && 'needs macOS and cc' }, () => {
  const r = check('--min', '10.15', join(dir, 'swift-no-rpath'));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL .*swift-no-rpath loads @rpath\/libswiftThing\.dylib through @rpath, but carries no LC_RPATH to \/usr\/lib\/swift/);
});

test('a Swift runtime library through an LC_RPATH to /usr/lib/swift passes; any other @rpath library fails', { skip: !mac && 'needs macOS and cc' }, () => {
  assert.equal(check('--min', '10.15', join(dir, 'swift-rpath')).status, 0);
  const r = check('--min', '10.15', join(dir, 'other-rpath'));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL .*other-rpath loads @rpath\/libthing\.dylib, which is not a system library/);
});

test('a binary that needs a newer macOS than the package supports fails', { skip: !mac && 'needs macOS and cc' }, () => {
  const r = check('--min', '10.15', join(dir, 'too-new'));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL .*too-new needs macOS 14\.0, newer than 10\.15/);
});
