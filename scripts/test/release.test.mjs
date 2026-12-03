import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { clearGitRepoEnv } from '../git-env.mjs';
import { checkPackages, readPackages } from '../release/check-packages.mjs';
import { publish } from '../release/publish.mjs';
import { scan } from '../release/scan-public.mjs';
import { GITHUB_URL } from '../../share-link/server/copy.mjs';

clearGitRepoEnv();
const root = fileURLToPath(new URL('../../', import.meta.url));
const VERSION = '1.2.3';
const REPO = 'whileyouwereout/wywo';
const scratch = () => mkdtempSync(join(tmpdir(), 'wywo-release-test-'));
/** Spelt in halves: the public scan refuses the word anywhere in the tree, this file included. */
const NO_LICENCE = ['UN', 'LICENSED'].join('');

function executable(os, cpu) {
  const b = Buffer.alloc(128);
  if (os === 'win32') {
    b.write('MZ', 0, 'latin1');
    b.writeUInt32LE(0x40, 0x3c);
    b.write('PE\0\0', 0x40, 'latin1');
    b.writeUInt16LE({ x64: 0x8664, arm64: 0xaa64 }[cpu], 0x44);
  } else if (os === 'linux') {
    b.writeUInt32BE(0x7f454c46, 0);
    b.writeUInt16LE({ x64: 0x3e, arm64: 0xb7 }[cpu], 18);
  } else {
    b.writeUInt32LE(0xfeedfacf, 0);
    b.writeUInt32LE({ x64: 0x01000007, arm64: 0x0100000c }[cpu], 4);
  }
  return b;
}

function tarball(dir, name, version, files) {
  const src = mkdtempSync(join(tmpdir(), 'wywo-pkg-src-'));
  for (const [path, content, mode] of files) {
    mkdirSync(join(src, 'package', path, '..'), { recursive: true });
    writeFileSync(join(src, 'package', path), content);
    if (mode) chmodSync(join(src, 'package', path), mode);
  }
  execFileSync('tar', ['-czf', join(dir, `${name}-${version}.tgz`), '-C', src, 'package']);
}

/** A release of whileyouwereout with linux-x64, darwin-arm64 and win32-x64; change() edits each package's parts before packing. */
function release({ licensed = true, change = (_name, parts) => parts } = {}) {
  const dir = scratch();
  const common = licensed ? { license: 'MIT', repository: { type: 'git', url: `git+https://github.com/${REPO}.git` } } : { license: NO_LICENCE };
  const platforms = { 'linux-x64': ['linux', 'x64'], 'darwin-arm64': ['darwin', 'arm64'], 'win32-x64': ['win32', 'x64'] };
  for (const [platform, [os, cpu]] of Object.entries(platforms)) {
    const name = `wywo-${platform}`;
    const parts = change(name, {
      manifest: { name, version: VERSION, ...common, os: [os], cpu: [cpu], files: ['bin/'] },
      files: ['wrapped', 'wywo-render'].map((b) => [`bin/${b}${os === 'win32' ? '.exe' : ''}`, executable(os, cpu), os === 'win32' ? 0o644 : 0o755]),
    });
    tarball(dir, parts.manifest.name, parts.manifest.version, [['package.json', JSON.stringify(parts.manifest)], ...parts.files, ...(licensed ? [['LICENSE', 'MIT']] : [])]);
  }
  const parts = change('whileyouwereout', {
    manifest: {
      name: 'whileyouwereout', version: VERSION, ...common, type: 'module', bin: { whileyouwereout: 'bin/wywo.js', wywo: 'bin/wywo.js' },
      optionalDependencies: { 'wywo-darwin-arm64': VERSION, 'wywo-linux-x64': VERSION, 'wywo-win32-x64': VERSION },
    },
    files: [['bin/wywo.js', '#!/usr/bin/env node\n'], ['lib/bins.js', 'export const SUPPORTED = ["darwin-arm64", "linux-x64", "win32-x64"];\n']],
  });
  tarball(dir, 'whileyouwereout', VERSION, [['package.json', JSON.stringify(parts.manifest)], ...parts.files, ...(licensed ? [['LICENSE', 'MIT']] : [])]);
  return dir;
}

async function check(dir, opts = { repo: REPO }) {
  const { packages, cleanup } = readPackages(dir);
  try {
    return await checkPackages(packages, opts);
  } finally {
    cleanup();
  }
}

test('the npm package, website and public docs point to the release repository', () => {
  const url = `https://github.com/${REPO}`;
  const manifest = JSON.parse(readFileSync(join(root, 'cli/package.json'), 'utf8'));
  assert.equal(manifest.repository?.url, `git+${url}.git`);
  assert.equal(GITHUB_URL, url);

  const repoLink = /\b(?:([\w+]+:\/\/[\w.-]+)\/|github\.com\/)([\w.-]+\/[\w.-]+)/gi;
  const project = /^(?:whileyouwereout\/|[\w.-]+\/(?:wywo|while-you-were-out)(?:\.git)?$)/i;
  for (const path of ['README.md', 'cli/README.md', 'docs/SPEC.md', 'docs/RELEASE.md']) {
    const text = readFileSync(join(root, path), 'utf8');
    const links = [...text.matchAll(repoLink)].filter(([, , slug]) => project.test(slug));
    assert.ok(links.length > 0, `${path} links to the public repository`);
    for (const [link, origin, slug] of links) {
      assert.equal(slug.replace(/\.git$/, ''), REPO, `${path} refers to ${link}`);
      if (origin) assert.match(origin, /^(?:git\+)?https:\/\/github\.com$/, `${path} links to ${link}`);
    }
    for (const slug of text.match(/\bwhileyouwereout\/[\w.-]+/gi) ?? []) {
      assert.equal(slug.replace(/\.git$/, ''), REPO, `${path} refers to ${slug}`);
    }
  }

  const releaseNotes = readFileSync(join(root, 'docs/RELEASE.md'), 'utf8');
  const owner = /\| Organization or user \| `([^`]+)`/.exec(releaseNotes)?.[1];
  const repository = /\| Repository \| `([^`]+)`/.exec(releaseNotes)?.[1];
  assert.equal(`${owner}/${repository}`, REPO, 'npm trusted publisher setup');
  assert.equal(/--repo ([\w./-]+)/.exec(releaseNotes)?.[1], REPO, 'npm trust command');
});

test('one consistent release has no problems, and an unlicensed one is only held back from a real publish', async () => {
  const ok = await check(release(), { repo: REPO, tag: `v${VERSION}` });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.blockers, []);
  assert.deepEqual(ok.order.map((p) => p.manifest.name), ['wywo-darwin-arm64', 'wywo-linux-x64', 'wywo-win32-x64', 'whileyouwereout']);

  const unlicensed = await check(release({ licensed: false }), {});
  assert.deepEqual(unlicensed.problems, []);
  assert.ok(unlicensed.blockers.some((b) => b.includes(`licence is ${NO_LICENCE}`)));
  assert.ok(unlicensed.blockers.some((b) => /whileyouwereout has no LICENSE/.test(b)));
  assert.ok(unlicensed.blockers.some((b) => /repository\.url/.test(b)));
});

test('each way a release can disagree with itself is named', async () => {
  const cases = [
    [/wywo-linux-x64 is 1\.2\.4/, (n, p) => (n === 'wywo-linux-x64' ? { ...p, manifest: { ...p.manifest, version: '1.2.4' } } : p)],
    [/asks for wywo-linux-x64@\^1\.2\.3/, (n, p) => (n === 'whileyouwereout' ? { ...p, manifest: { ...p.manifest, optionalDependencies: { ...p.manifest.optionalDependencies, 'wywo-linux-x64': `^${VERSION}` } } } : p)],
    [/wywo-win32-x64: bin\/wywo-render is built for win32-arm64/, (n, p) => (n === 'wywo-win32-x64' ? { ...p, files: [p.files[0], ['bin/wywo-render.exe', executable('win32', 'arm64'), 0o644]] } : p)],
    [/wywo-win32-x64 has no bin\/wrapped/, (n, p) => (n === 'wywo-win32-x64' ? { ...p, files: [['bin/wrapped', executable('win32', 'x64'), 0o755], p.files[1]] } : p)],
    [/wywo-darwin-arm64 has cpu \["x64"\]/, (n, p) => (n === 'wywo-darwin-arm64' ? { ...p, manifest: { ...p.manifest, cpu: ['x64'] } } : p)],
    [/wywo-darwin-arm64: bin\/wrapped is built for darwin-x64/, (n, p) => (n === 'wywo-darwin-arm64' ? { ...p, files: [['bin/wrapped', executable('darwin', 'x64'), 0o755], p.files[1]] } : p)],
    [/bin\/wywo-render is not executable/, (n, p) => (n === 'wywo-linux-x64' ? { ...p, files: [p.files[0], ['bin/wywo-render', executable('linux', 'x64'), 0o644]] } : p)],
    [/no package for wywo-linux-arm64/, (n, p) => (n === 'whileyouwereout' ? { ...p, manifest: { ...p.manifest, optionalDependencies: { ...p.manifest.optionalDependencies, 'wywo-linux-arm64': VERSION } } } : p)],
    [/lib\/bins\.js supports darwin-arm64; optionalDependencies list darwin-arm64, linux-x64, win32-x64/, (n, p) => (n === 'whileyouwereout' ? { ...p, files: [p.files[0], ['lib/bins.js', 'export const SUPPORTED = ["darwin-arm64"];\n']] } : p)],
    [/wywo-linux-x64 names a different repository/, (n, p) => (n === 'wywo-linux-x64' ? { ...p, manifest: { ...p.manifest, repository: { type: 'git', url: 'git+https://github.com/other/thing.git' } } } : p)],
    [/whileyouwereout carries vendor\//, (n, p) => (n === 'whileyouwereout' ? { ...p, files: [...p.files, ['vendor/linux-x64/wrapped', 'x']] } : p)],
    [/whileyouwereout's bins are wywo, not whileyouwereout and wywo/, (n, p) => (n === 'whileyouwereout' ? { ...p, manifest: { ...p.manifest, bin: { wywo: 'bin/wywo.js' } } } : p)],
    [/whileyouwereout's bins whileyouwereout and wywo do not share one entry/, (n, p) => (n === 'whileyouwereout' ? { ...p, manifest: { ...p.manifest, bin: { whileyouwereout: 'bin/wywo.js', wywo: 'bin/other.js' } } } : p)],
  ];
  for (const [want, change] of cases) {
    const { problems } = await check(release({ change }));
    assert.ok(problems.some((p) => want.test(p)), `${want} not in ${JSON.stringify(problems)}`);
  }
  const wrongTag = await check(release(), { repo: REPO, tag: 'v9.9.9' });
  assert.ok(wrongTag.problems.some((p) => /tag v9\.9\.9 is not v1\.2\.3/.test(p)));
  const otherRepo = await check(release(), { repo: 'someone/fork' });
  assert.ok(otherRepo.problems.some((p) => /not git\+https:\/\/github\.com\/someone\/fork\.git/.test(p)));
});

test('packages that all name a fork fail the release check', async () => {
  const fork = 'someone/fork';
  const dir = release({ change: (_name, parts) => ({
    ...parts,
    manifest: { ...parts.manifest, repository: { type: 'git', url: `git+https://github.com/${fork}.git` } },
  }) });
  for (const options of [{}, { repo: fork }]) {
    const { problems } = await check(dir, options);
    assert.ok(problems.some((problem) => problem.includes('git+https://github.com/whileyouwereout/wywo.git')), problems.join('\n'));
  }
});

/** An npm stand-in: `view` answers from the published list, `publish` records the call and adds to it. */
function fakeNpm({ published = [], failOn = '' } = {}) {
  const dir = scratch();
  const state = join(dir, 'published');
  const calls = join(dir, 'calls');
  writeFileSync(state, published.map((p) => `${p}\n`).join(''));
  writeFileSync(calls, '');
  const npm = join(dir, 'npm');
  writeFileSync(npm, `#!/bin/sh
echo "$*" >> "${calls}"
case "$1" in
  --version) echo 11.6.0 ;;
  view) if grep -qx "$2" "${state}"; then echo "\\"\${2##*@}\\""; else echo "npm error code E404" >&2; exit 1; fi ;;
  publish)
    name=$(basename "$2" .tgz)
    [ -n "${failOn}" ] && [ "$name" = "${failOn}" ] && { echo "npm error 403" >&2; exit 1; }
    case " $* " in *" --dry-run "*) ;; *) echo "$name" | sed 's/-\\([0-9][^-]*\\)$/@\\1/' >> "${state}" ;; esac ;;
esac
`);
  chmodSync(npm, 0o755);
  const publishes = () => readFileSync(calls, 'utf8').split('\n').filter((l) => l.startsWith('publish ')).map((l) => l.split(' ')[1].split('/').pop());
  return { npm, publishes, calls: () => readFileSync(calls, 'utf8') };
}

async function withNpm(npm, fn) {
  const before = process.env.NPM;
  process.env.NPM = npm;
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.NPM;
    else process.env.NPM = before;
  }
}

test('publishing goes platform packages first and whileyouwereout last, and a re-run skips what is already up', async () => {
  const dir = release();
  const npm = fakeNpm({ published: [`wywo-darwin-arm64@${VERSION}`] });
  await withNpm(npm.npm, () => publish({ dir, repo: REPO, tag: `v${VERSION}` }, () => {}));
  assert.deepEqual(npm.publishes(), [`wywo-linux-x64-${VERSION}.tgz`, `wywo-win32-x64-${VERSION}.tgz`, `whileyouwereout-${VERSION}.tgz`]);
  assert.match(npm.calls(), /--access public --tag latest/);
});

test('a failed platform publish stops before whileyouwereout', async () => {
  const dir = release();
  const npm = fakeNpm({ failOn: `wywo-linux-x64-${VERSION}` });
  await withNpm(npm.npm, () => assert.rejects(publish({ dir, repo: REPO }, () => {}), /run again to continue/));
  assert.deepEqual(npm.publishes(), [`wywo-darwin-arm64-${VERSION}.tgz`, `wywo-linux-x64-${VERSION}.tgz`]);
});

/** npm as each Node the release workflow may name bundles it: the real-npm test must run the same major. */
const NPM_MAJOR_OF_NODE = { 24: 11, 26: 11 };

test('the real npm gets each tarball as a path: publish.mjs given a relative folder dry-runs every package, as the workflow runs it', async () => {
  const node = Number(/NODE_VERSION: '(\d+)'/.exec(readFileSync(join(root, '.github/workflows/release.yml'), 'utf8'))[1]);
  const want = NPM_MAJOR_OF_NODE[node];
  assert.ok(want, `the release workflow's Node ${node} has no npm major in NPM_MAJOR_OF_NODE; add it`);
  const npmVersion = spawnSync('npm', ['--version'], { encoding: 'utf8' }).stdout.trim();
  assert.equal(Number(npmVersion.split('.')[0]), want, `this test needs npm ${want}, the one the release workflow's Node ${node} brings; npm here is ${npmVersion}`);

  const work = scratch();
  cpSync(release(), join(work, 'packages'), { recursive: true });
  const registry = createServer((_, res) => res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"Not found"}'));
  await new Promise((ok) => registry.listen(0, '127.0.0.1', ok));
  const env = { ...process.env, npm_config_registry: `http://127.0.0.1:${registry.address().port}/`, npm_config_cache: join(work, 'npm'), npm_config_update_notifier: 'false', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0', npm_config_proxy: 'http://127.0.0.1:9', npm_config_https_proxy: 'http://127.0.0.1:9', npm_config_noproxy: '127.0.0.1' };
  delete env.NPM;
  try {
    const child = spawn(process.execPath, [join(root, 'scripts/release/publish.mjs'), 'packages', '--repo', REPO, '--tag', `v${VERSION}`, '--dry-run'], { cwd: work, env });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const code = await new Promise((ok) => child.on('close', ok));
    assert.equal(code, 0, out);
    for (const name of ['wywo-darwin-arm64', 'wywo-linux-x64', 'wywo-win32-x64', 'whileyouwereout']) assert.match(out, new RegExp(`${name}@${VERSION} would be published`));
    assert.doesNotMatch(out, /ls-remote/);
  } finally {
    registry.close();
  }
});

test('an unlicensed release is never published, but its dry run goes through', async () => {
  const dir = release({ licensed: false });
  const real = fakeNpm();
  await withNpm(real.npm, () => assert.rejects(publish({ dir }, () => {}), /not ready for a real publish/));
  assert.deepEqual(real.publishes(), []);
  const dry = fakeNpm();
  await withNpm(dry.npm, () => publish({ dir, dryRun: true }, () => {}));
  assert.equal(dry.publishes().length, 4);
  assert.ok(dry.calls().split('\n').filter((l) => l.startsWith('publish ')).every((l) => l.endsWith('--dry-run')));
});

test('the privacy scan finds home paths, names, addresses, cache copies and stray recaps, and passes placeholders', () => {
  const tree = scratch();
  const cache = scratch();
  const put = (path, content) => {
    mkdirSync(join(tree, path, '..'), { recursive: true });
    writeFileSync(join(tree, path), content);
  };
  put('ok.md', 'cd /Users/test/code and /home/p; mail a@example.com or b@x.invalid; git@github.com:someone/x; share-link/home/wide.png; version 10.0.1.2; lan 192.168.1.20\n');
  // Built at run time so this file, which the public export carries, holds none of these itself.
  put('home.md', `line one\nsee ${['', 'Users', 'realname', 'code'].join('/')}\n`);
  put('user.md', 'https://github.com/OwnerName/private\n');
  put('term.md', 'hello Firstname\n');
  put('mail.md', `write to ${['person', 'company.io'].join('@')}\n`);
  put('Firstname-notes/a.txt', 'nothing\n');
  put('net.md', `ssh ${['box', 'tail1234', 'ts', 'net'].join('.')} or ${[100, 101, 7, 9].join('.')}\n`);
  put('whose.md', `measured on the ${'owner'}'s Mac\n`);
  put('pkg/package.json', JSON.stringify({ name: 'p', license: NO_LICENCE }));
  put('cards/wide.png', Buffer.from('\x89PNG real card'));
  writeFileSync(join(cache, 'wide.png'), Buffer.from('\x89PNG real card'));
  put('data/recap.json', JSON.stringify({ schema: 1, generatedAt: '2026-01-01T00:00:00Z', totals: {} }));

  const { files, findings } = scan(tree, { username: 'ownername', terms: ['firstname'], identities: [], cache, ownHome: 'ownhomedir' });
  const got = findings.map((f) => `${f.path}:${f.line ?? '-'} ${f.kind}`);
  assert.equal(files, 11);
  assert.deepEqual(got.filter((g) => g.startsWith('ok.md')), []);
  for (const want of ['home.md:2 home path', 'user.md:1 GitHub username', 'term.md:1 private term', 'mail.md:1 email address', 'Firstname-notes/a.txt:- private term', 'net.md:1 network address', 'whose.md:1 whose machine', 'pkg/package.json:1 unlicensed', 'cards/wide.png:- cache copy', 'data/recap.json:- recap']) {
    assert.ok(got.includes(want), `${want} not in ${JSON.stringify(got)}`);
  }
  assert.equal(got.filter((g) => g === 'net.md:1 network address').length, 2);
});

test('a workflow passes only when every runs-on is GitHub-hosted, directly or as a variable\'s fallback', () => {
  const tree = scratch();
  mkdirSync(join(tree, '.github/workflows'), { recursive: true });
  const wf = (name, body) => writeFileSync(join(tree, '.github/workflows', name), body);
  wf('ok.yml', [
    'jobs:',
    '  a:',
    '    runs-on: ubuntu-latest',
    '  b:',
    `    runs-on: \${{ fromJSON(vars.CI_RUNS_ON || '["ubuntu-latest"]') }}`,
    '  c:',
    '    strategy: { matrix: { include: [{ platform: x, runner: macos-15-intel }, { platform: y, runner: ubuntu-24.04-arm }] } }',
    '    runs-on: ${{ matrix.runner }}',
  ].join('\n'));
  wf('bad.yml', [
    'jobs:',
    '  a:',
    '    runs-on: [self-hosted, wywo-mac]',
    '  b:',
    '    runs-on: ${{ fromJSON(vars.CI_MAC_RUNS_ON) }}',
    '  c:',
    `    runs-on: \${{ fromJSON(vars.CI_RUNS_ON || '"boxes"') }}`,
  ].join('\n'));
  const { findings } = scan(tree, { username: 'ownername', terms: ['firstname'], cache: scratch(), ownHome: 'ownhomedir' });
  assert.deepEqual(findings.map((f) => `${f.path}:${f.line} ${f.kind}`), ['.github/workflows/bad.yml:3 runner', '.github/workflows/bad.yml:5 runner', '.github/workflows/bad.yml:7 runner']);
});

test('a listed synthetic asset counts only when its command remakes it byte for byte, and then is no cache copy', () => {
  const tree = scratch();
  const cache = scratch();
  const card = Buffer.from('PNG synthetic card');
  mkdirSync(join(tree, 'home'), { recursive: true });
  mkdirSync(join(tree, 'scripts/release'), { recursive: true });
  writeFileSync(join(tree, 'home/wide.png'), card);
  writeFileSync(join(tree, 'home/stale.png'), Buffer.from('PNG an older card'));
  writeFileSync(join(cache, 'card.png'), card);
  writeFileSync(join(tree, 'scripts/release/synthetic-assets.json'), JSON.stringify({
    'home/wide.png': { from: 'sample.json', make: ['wywo-render', 'cards', 'sample.json', '--out-dir', '{out}'], output: 'card.png' },
    'home/stale.png': { from: 'sample.json', make: ['wywo-render', 'cards', 'sample.json', '--out-dir', '{out}'], output: 'card.png' },
  }));
  const render = join(scratch(), 'wywo-render');
  writeFileSync(render, `#!/bin/sh\nprintf 'PNG synthetic card' > "$4/card.png"\n`);
  chmodSync(render, 0o755);
  const { findings, proven } = scan(tree, { username: 'ownername', terms: ['firstname'], cache, ownHome: 'ownhomedir', render });
  assert.deepEqual(proven, ['home/wide.png']);
  assert.deepEqual(findings.map((f) => `${f.path} ${f.kind}`), ['home/stale.png synthetic asset']);
});

// The private-data scan, with the synthetic term "firstname". Every encoded value is made at run time, so this file,
// which the public export carries, holds none of them itself.
const TERM = 'firstname';
const scanTree = () => {
  const tree = scratch();
  const cache = scratch();
  const put = (path, content) => {
    mkdirSync(join(tree, path, '..'), { recursive: true });
    writeFileSync(join(tree, path), content);
  };
  return { tree, cache, put, run: () => scan(tree, { username: 'ownername', terms: [TERM], cache, ownHome: 'ownhomedir' }) };
};
const label = (f) => `${f.path}:${f.line ?? '-'} ${f.kind}${f.decoded ? ` in ${f.decoded}` : ''}`;
const pins = (put, entries) => put('scripts/release/pinned-binaries.json', JSON.stringify(Object.fromEntries(entries.map(([path, bytes]) => [path, { sha256: createHash('sha256').update(bytes).digest('hex'), licence: 'MIT', source: 'made by this test' }]))));
/** Canonical base64 that spells the term by chance, as a real card's payload can; its bytes are binary and hold no term. */
const CHANCE = `xQ${TERM}${'A'.repeat(61)}`;
const CHANCE_BYTES = Buffer.from(CHANCE, 'base64');
const CARD_FIELD = { CARD: { line: '^export const CARD = \\{ base64: "(?<base64>[^"]*)" \\};$', file: 'home/wide.bin' } };
const generatedTree = ({ exit = 0, payload = CHANCE, bytes = CHANCE_BYTES, pinned = true } = {}) => {
  const t = scanTree();
  t.put('scripts/gen-check.mjs', 'process.exit(Number(process.argv[2]));\n');
  t.put('scripts/release/generated-modules.json', JSON.stringify({ 'server/card.gen.mjs': { generator: ['node', 'scripts/gen-check.mjs', String(exit)], fields: CARD_FIELD } }));
  t.put('home/wide.bin', bytes);
  pins(t.put, pinned ? [['home/wide.bin', bytes]] : []);
  t.put('server/card.gen.mjs', `// Generated. Do not edit.\nexport const CARD = { base64: "${payload}" };\nexport const DIGEST = "${Buffer.from(TERM).toString('hex')}";\n`);
  return t;
};

test('a listed generated module is trusted only once its generator makes it and each declared field decodes canonically to its remade or pinned file', () => {
  assert.equal(CHANCE_BYTES.toString('base64'), CHANCE);
  assert.ok(!CHANCE_BYTES.toString('latin1').toLowerCase().includes(TERM));
  const proven = generatedTree().run();
  assert.deepEqual(proven.findings.map(label), ['server/card.gen.mjs:3 private term in hex'], 'the declared field is read as its file; a hex run elsewhere in the module is still decoded');
  assert.deepEqual(proven.embedded.map((e) => `${e.path}:${e.line} ${e.field} = ${e.copies}`), ['server/card.gen.mjs:2 CARD = home/wide.bin']);

  const unmade = generatedTree({ exit: 1 }).run();
  for (const want of ['server/card.gen.mjs:- generated module', 'server/card.gen.mjs:2 private term', 'server/card.gen.mjs:2 embedded blob']) assert.ok(unmade.findings.map(label).includes(want), `${want}: a module its generator does not make is plain text`);
  assert.deepEqual(unmade.embedded, []);

  const short = CHANCE_BYTES.subarray(0, 53);
  const canonical = short.toString('base64');
  const loose = `${canonical.slice(0, -2)}${canonical.at(-2) === 'A' ? 'B' : 'A'}=`;
  assert.ok(loose !== canonical && Buffer.from(loose, 'base64').equals(short), 'the same bytes in a non-canonical spelling');
  const uncanonical = generatedTree({ payload: loose, bytes: short }).run();
  assert.ok(uncanonical.findings.some((f) => f.kind === 'generated module' && /not canonical/.test(f.text)), 'a non-canonical field is refused');
  assert.deepEqual(uncanonical.embedded, []);

  const unpinned = generatedTree({ pinned: false }).run();
  const got = unpinned.findings.map(label);
  for (const want of ['home/wide.bin:- unproven binary', 'server/card.gen.mjs:2 generated module', 'server/card.gen.mjs:2 private term']) assert.ok(got.includes(want), `${want}: a field's file must itself be remade or pinned`);
});

test('a generated module the scan cannot prove vouches for nothing: its payloads are blobs and their decoded bytes are scanned', () => {
  const t = scanTree();
  // Sol's case: a quoted base64 home path whose bytes another file in the tree holds.
  const home = ['', 'Users', 'Firstname', 'code', 'private-project', 'notes.md'].join('/');
  const encoded = Buffer.from(home).toString('base64');
  assert.ok(encoded.length >= 64);
  t.put('data/path.txt', home);
  t.put('server/card.gen.mjs', `export const CARD = { base64: "${encoded}" };\n`);
  t.put('home/wide.bin', CHANCE_BYTES);
  pins(t.put, [['home/wide.bin', CHANCE_BYTES]]);
  t.put('server/copy.gen.mjs', `export const CARD = { base64: "${CHANCE}" };\n`);
  // 46 bytes are 62 characters and two of padding, 64 in all: a blob. 63 characters are not.
  const padded = Buffer.from(Array.from({ length: 46 }, (_, i) => (i * 41 + 7) & 255)).toString('base64');
  assert.equal(padded.length, 64);
  assert.ok(padded.endsWith('=='));
  t.put('server/edge.gen.mjs', `export const A = "${padded}";\nexport const B = "${'Q'.repeat(63)}";\n`);
  const got = t.run().findings.map(label);
  for (const want of ['server/card.gen.mjs:1 home path in base64', 'server/card.gen.mjs:1 embedded blob', 'server/copy.gen.mjs:1 private term', 'server/copy.gen.mjs:1 embedded blob', 'server/edge.gen.mjs:1 embedded blob']) {
    assert.ok(got.includes(want), `${want} not in ${JSON.stringify(got)}`);
  }
  assert.ok(!got.includes('server/edge.gen.mjs:2 embedded blob'), '63 characters are under the line');
});

test('encoded names and home paths are found in any text file: quotes, base64url, templates, split strings, data URIs, short runs, hex, percent and escapes', () => {
  const t = scanTree();
  const said = 'made by Firstname';
  const b64 = Buffer.from(said).toString('base64');
  const url = Buffer.from(`${said} \xfb\xef\xbe\xff`, 'latin1').toString('base64url');
  assert.match(url, /[-_]/);
  const split = Buffer.from(`made by ${'Firstname'} at home`).toString('base64');
  assert.ok(!Buffer.from(split.slice(0, 16), 'base64').toString().toLowerCase().includes(TERM) && !Buffer.from(split.slice(16), 'base64').toString().toLowerCase().includes(TERM));
  const short = Buffer.from('Firstname!').toString('base64');
  assert.equal(short.length, 16);
  const hex = Buffer.from('Firstname').toString('hex');
  const percent = [...'Firstname'].map((c) => `%${c.charCodeAt(0).toString(16)}`).join('');
  const xEsc = [...'Firstname'].map((c) => `\\x${c.charCodeAt(0).toString(16)}`).join('');
  const uEsc = [...'Firstname'].map((c) => `\\u00${c.charCodeAt(0).toString(16)}`).join('');
  const home = Buffer.from(['', 'Users', 'Someone', 'secret'].join('/')).toString('base64');
  t.put('src/notes.mjs', [
    `const a = '${b64}';`,
    `const b = "${url}";`,
    `const c = \`${b64}\`;`,
    `const d = "${split.slice(0, 16)}" + "${split.slice(16)}";`,
    `const e = "data:text/plain;base64,${b64}";`,
    `const f = "${short}";`,
    `const g = "${hex}";`,
    `const h = "${percent}";`,
    `const i = "${xEsc}";`,
    `const j = "${uEsc}";`,
    `const k = "${home}";`,
  ].join('\n'));
  const got = t.run().findings.map(label);
  assert.deepEqual(got, [
    'src/notes.mjs:1 private term in base64',
    'src/notes.mjs:2 private term in base64',
    'src/notes.mjs:3 private term in base64',
    'src/notes.mjs:4 private term in base64',
    'src/notes.mjs:5 private term in base64',
    'src/notes.mjs:6 private term in base64',
    'src/notes.mjs:7 private term in hex',
    'src/notes.mjs:8 private term in percent-escapes',
    'src/notes.mjs:9 private term in escapes',
    'src/notes.mjs:10 private term in escapes',
    'src/notes.mjs:11 home path in base64',
  ]);
});

/** A 1 × 1 PNG with a compressed text chunk, so the words are in the file but not in its bytes as text. */
function pngWithComment(text) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, crc]);
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0])),
    chunk('zTXt', Buffer.concat([Buffer.from('Comment\0\0', 'latin1'), deflateSync(Buffer.from(text))])),
    chunk('IDAT', deflateSync(Buffer.from([0, 0]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A JPEG of the given segments ([marker, bytes]) and entropy-coded scan data, as a camera or encoder lays one out. */
function jpegOf(segments, scan) {
  const seg = ([m, data]) => {
    const head = Buffer.from([0xff, m, 0, 0]);
    head.writeUInt16BE(data.length + 2, 2);
    return Buffer.concat([head, data]);
  };
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...segments.map(seg), seg([0xda, Buffer.from([1, 1, 0, 0, 63, 0])]), scan, Buffer.from([0xff, 0xd9])]);
}
/** An ISO media box. */
const box = (type, ...payload) => {
  const body = Buffer.concat(payload);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
};

test('a binary is read where it can hold words, segments, chunks, boxes and names, but not its compressed pixels or samples', () => {
  const t = scanTree();
  const term = (enc) => Buffer.from('made by Firstname', enc);
  // An address that compressed pixels spelled in a real JPEG's scan data, built here so this file holds none itself.
  const chance = Buffer.from(`\x12\x34 ${['x', 'pc.as'].join('@')} \x56\x78`, 'latin1');
  t.put('media/comment.jpg', jpegOf([[0xfe, term('latin1')]], Buffer.from([1, 2, 3])));
  t.put('media/exif.jpg', jpegOf([[0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from([0x9c, 0x9d, 1, 0]), term('utf16le')])]], Buffer.from([1, 2, 3])));
  t.put('media/scan.jpg', jpegOf([[0xe0, Buffer.from('JFIF\0', 'latin1')]], chance));
  t.put('media/text.png', pngWithComment('made by Firstname'));
  t.put('media/title.mp4', Buffer.concat([box('ftyp', Buffer.from('isom', 'latin1')), box('moov', box('udta', box('titl', Buffer.from([0, 0, 0, 0, 0x15, 0xc7, 0xfe, 0xff]), Buffer.from(term('utf16le')).swap16()))), box('mdat', chance)]));
  t.put('media/broken.jpg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x40, 0x00]), Buffer.from('short')]));
  const got = t.run().findings.filter((f) => f.kind !== 'unproven binary').map(label).sort();
  assert.deepEqual(got, [
    'media/broken.jpg:- binary format',
    'media/comment.jpg:- private term',
    'media/exif.jpg:- private term',
    'media/text.png:- private term',
    'media/title.mp4:- private term',
  ], 'the term in a COM segment, in EXIF as UTF-16, in a zTXt chunk and in an MP4 title is found; the address in JPEG scan data and in mdat is not');
});

test('a binary must be remade or pinned, its contents are still scanned, and a copy of it in the cache counts under any name and at any path', () => {
  const t = scanTree();
  const badge = pngWithComment('made by Firstname');
  assert.ok(!badge.toString('latin1').toLowerCase().includes(TERM), 'the term is compressed out of sight, and the scan inflates zTXt to find it');
  t.put('art/badge.png', badge);
  t.put('art/badge.bin', badge);
  const run = Buffer.from([0, 1, 2, 3, 250, 251, 252, 253]);
  t.put('art/copy.bin', run);
  mkdirSync(join(t.cache, 'run-1/out'), { recursive: true });
  writeFileSync(join(t.cache, 'run-1/out/frame.dat'), run);
  const same = Buffer.from([0, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  t.put('art/same.png', same);
  mkdirSync(join(t.cache, 'run-2/art'), { recursive: true });
  writeFileSync(join(t.cache, 'run-2/art/same.png'), same);
  const pinned = Buffer.concat([Buffer.from([0]), Buffer.from(' made by Firstname')]);
  t.put('art/pinned.bin', pinned);
  writeFileSync(join(t.cache, 'run-1/out/pinned.bin'), pinned);
  t.put('art/stale.bin', Buffer.from([0, 1]));
  pins(t.put, [['art/pinned.bin', pinned], ['art/stale.bin', Buffer.from([0, 2])]]);
  const got = t.run().findings.map(label).sort();
  assert.deepEqual(got, [
    'art/badge.bin:- private term',
    'art/badge.bin:- unproven binary',
    'art/badge.png:- private term',
    'art/badge.png:- unproven binary',
    'art/copy.bin:- cache copy',
    'art/copy.bin:- unproven binary',
    'art/pinned.bin:- private term',
    'art/same.png:- cache copy',
    'art/same.png:- unproven binary',
    'art/stale.bin:- pinned binary',
    'art/stale.bin:- unproven binary',
  ]);
});

test('identities that are common words or CI defaults are no private terms, so a runner named user or runner scans clean', () => {
  const tree = scratch();
  cpSync(join(root, 'scripts/release/scan-public.mjs'), join(tree, 'scan-public.mjs'));
  writeFileSync(join(tree, 'notes.md'), 'built on Alexs-MacBook-Pro\n');
  const { findings } = scan(tree, { username: 'ownername', terms: ['firstname'], identities: ['user', 'runner', 'ubuntu', 'admin', 'Alexs-MacBook-Pro'], cache: scratch(), ownHome: 'ownhomedir' });
  assert.deepEqual(findings.map((f) => `${f.path}:${f.line} ${f.kind}`), ['notes.md:1 git identity']);
});

const EXPORT_TEST = 'export-public.sh refuses without a LICENSE, and otherwise makes one commit with no remote';

/** A scratch repo holding scripts/release, cli/package.json and research/, with LICENSE when licensed. */
function exportRepo({ licensed }) {
  const repo = scratch();
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com' } });
  cpSync(join(root, 'scripts/release'), join(repo, 'scripts/release'), { recursive: true });
  for (const f of ['git-env.sh', 'git-env.mjs']) cpSync(join(root, 'scripts', f), join(repo, 'scripts', f));
  mkdirSync(join(repo, 'cli'));
  writeFileSync(join(repo, 'cli/package.json'), JSON.stringify({ name: 'whileyouwereout', version: VERSION, license: 'MIT' }));
  mkdirSync(join(repo, 'research'));
  writeFileSync(join(repo, 'research/notes.md'), 'private research\n');
  if (licensed) writeFileSync(join(repo, 'LICENSE'), 'MIT\n');
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://github.com/acme-owner/thing.git');
  git('add', '.');
  git('commit', '-q', '-m', 'one');
  return { repo, git };
}

/** The machine's own account and host names never reach the scan here: WYWO_SCAN_LOCAL_NAMES stands in for them, with CI's usual ones. */
const exportIn = (repo, home, env = process.env) => spawnSync('sh', [join(repo, 'scripts/release/export-public.sh')], { encoding: 'utf8', env: { ...env, HOME: home, WYWO_PRIVATE_TERMS: 'Firstname', WYWO_SCAN_LOCAL_NAMES: 'user,runner' } });

test(EXPORT_TEST, () => {
  const home = scratch();
  const { repo, git } = exportRepo({ licensed: false });
  const refused = exportIn(repo, home);
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.match(refused.stdout, /has no LICENSE file/);
  const short = git('rev-parse', '--short=12', 'HEAD').trim();
  assert.throws(() => readFileSync(join(home, '.cache/agent-wrapped/public-export', short, '.git/HEAD')));

  writeFileSync(join(repo, 'LICENSE'), 'MIT\n');
  git('add', 'LICENSE');
  git('commit', '-q', '-m', 'two');
  const made = exportIn(repo, home);
  assert.equal(made.status, 0, made.stdout + made.stderr);
  const out = join(home, '.cache/agent-wrapped/public-export', git('rev-parse', '--short=12', 'HEAD').trim());
  const exported = (...args) => execFileSync('git', ['-C', out, ...args], { encoding: 'utf8' }).trim();
  assert.equal(exported('rev-list', '--count', 'HEAD'), '1');
  assert.equal(exported('remote'), '');
  assert.equal(exported('log', '-1', '--format=%an <%ae>'), 'while you were out <noreply@whileyouwereout.dev>');
  const listed = exported('ls-tree', '-r', '--name-only', 'HEAD').split('\n');
  assert.ok(listed.includes('LICENSE') && listed.includes('cli/package.json') && listed.includes('scripts/release/export-public.sh'));
  assert.ok(!listed.some((p) => p.startsWith('research/')));
});

test("a GIT_DIR inherited from a hook in a linked worktree reaches neither this suite's git nor export-public.sh's", () => {
  const victim = scratch();
  const clean = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete clean[k];
  execFileSync('git', ['init', '-q', '-b', 'main', victim], { env: clean });
  const config = () => readFileSync(join(victim, '.git/config'), 'utf8');
  const before = config();
  const hook = { ...clean, GIT_DIR: join(victim, '.git') };

  const suite = spawnSync(process.execPath, ['--test', `--test-name-pattern=^${EXPORT_TEST}$`, fileURLToPath(import.meta.url)], { encoding: 'utf8', env: hook });
  assert.equal(suite.status, 0, suite.stdout + suite.stderr);
  assert.equal(config(), before, "the suite's git changed the repo GIT_DIR names");

  const { repo } = exportRepo({ licensed: true });
  const made = exportIn(repo, scratch(), hook);
  assert.equal(made.status, 0, made.stdout + made.stderr);
  assert.equal(config(), before, "export-public.sh's git changed the repo GIT_DIR names");
  assert.equal(execFileSync('git', ['-C', victim, 'remote'], { encoding: 'utf8', env: clean }), '');
});
