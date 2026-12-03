import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const workflow = readFileSync(`${root}.github/workflows/check.yml`, 'utf8');
const step = workflow.match(/- name: (.+)\n\s+id: diff\n/)[1];
const scopedJobs = workflow.match(/SCOPED_JOBS: (.+)\n/)[1];
const REPO = 'owner/repo';
const TOKEN = 't0ken';

const sha = (n) => n.toString(16).padStart(40, '0');
const allPass = { scope: 'success', linux: 'success', windows: 'success', 'linux-clip': 'success', mac: 'success' };

function run(id, commit, jobs = allPass, { conclusion = 'success', event = 'push', scopeStep = step } = {}) {
  return {
    id,
    head_sha: commit,
    head_branch: 'main',
    event,
    status: 'completed',
    conclusion,
    html_url: `https://github.com/${REPO}/actions/runs/${id}`,
    jobs: Object.entries(jobs).map(([name, c]) => ({
      name,
      status: 'completed',
      conclusion: c,
      steps: name === 'scope' && c === 'success' ? [{ name: 'Set up job', conclusion: 'success' }, { name: scopeStep, conclusion: 'success' }] : [],
    })),
  };
}

function fakeGitHub({ commits, runs, failing }) {
  return createServer((req, res) => {
    const url = new URL(req.url, 'http://fake');
    const reply = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return reply(401, { message: 'Bad credentials' });
    if (failing?.test(url.pathname)) return reply(502, { message: 'Server Error' });
    let m;
    if (url.pathname === `/repos/${REPO}/actions/workflows/check.yml/runs`) {
      const branch = url.searchParams.get('branch');
      const status = url.searchParams.get('status');
      const listed = runs
        .filter((r) => (!branch || r.head_branch === branch) && (!status || r.status === status || r.conclusion === status))
        .sort((a, b) => b.id - a.id)
        .map(({ jobs, ...r }) => r);
      return reply(200, { total_count: listed.length, workflow_runs: listed });
    }
    if ((m = url.pathname.match(/^\/repos\/owner\/repo\/actions\/runs\/(\d+)\/jobs$/))) {
      return reply(200, { jobs: runs.find((r) => r.id === Number(m[1])).jobs });
    }
    if ((m = url.pathname.match(/^\/repos\/owner\/repo\/compare\/(\w+)\.\.\.(\w+)$/))) {
      const from = commits.findIndex((c) => c.sha === m[1]);
      const to = commits.findIndex((c) => c.sha === m[2]);
      if (from < 0 || to < 0) return reply(404, { message: 'Not Found' });
      const status = from < to ? 'ahead' : from === to ? 'identical' : 'behind';
      const files = [...new Set(commits.slice(from + 1, to + 1).flatMap((c) => c.files))];
      return reply(200, {
        status,
        ahead_by: Math.max(0, to - from),
        behind_by: Math.max(0, from - to),
        files: files.map((filename) => ({ filename, status: 'modified' })),
      });
    }
    return reply(404, { message: 'Not Found' });
  });
}

async function sinceGreen({ commits, runs = [], failing, head = commits.at(-1).sha }) {
  const server = fakeGitHub({ commits, runs, failing });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await new Promise((resolve) => {
      execFile(
        process.execPath,
        [`${root}scripts/since-green.mjs`],
        {
          env: {
            PATH: process.env.PATH,
            GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
            GH_TOKEN: TOKEN,
            GITHUB_REPOSITORY: REPO,
            GITHUB_SHA: head,
            GITHUB_WORKFLOW_REF: `${REPO}/.github/workflows/check.yml@refs/heads/main`,
            SCOPED_JOBS: scopedJobs,
          },
          timeout: 20_000,
        },
        (err, stdout, stderr) => resolve({ code: err ? err.code : 0, paths: stdout.split('\n').filter(Boolean), stderr }),
      );
    });
  } finally {
    server.close();
  }
}

const history = (...files) => files.map((f, i) => ({ sha: sha(i + 1), files: f }));

test('a run cancelled while pending is covered by the next: scoped from the last green run, not the push before', async () => {
  const commits = history(['engine/src/lib.rs'], ['render-native/src/clip.rs', 'story/src/main.ts', 'share-link/page.mjs'], ['.agents/skills/x.mjs']);
  const runs = [
    run(10, commits[0].sha),
    run(11, commits[1].sha, Object.fromEntries(Object.keys(allPass).map((j) => [j, 'cancelled'])), { conclusion: 'cancelled' }),
  ];
  const { code, paths, stderr } = await sinceGreen({ commits, runs });
  assert.equal(code, 0, stderr);
  assert.deepEqual(paths.sort(), ['.agents/skills/x.mjs', 'render-native/src/clip.rs', 'share-link/page.mjs', 'story/src/main.ts']);
  assert.match(stderr, new RegExp(`base ${commits[0].sha} from push run`));
});

test('the jobs scope skipped keep a run green; a skipped mac or a scope from before this rule does not', async () => {
  const commits = history(['engine/a.rs'], ['score/b.ts'], ['cli/c.js'], ['look/d.json']);
  const runs = [
    run(20, commits[0].sha, { ...allPass, linux: 'skipped', windows: 'skipped', 'linux-clip': 'skipped' }, { event: 'workflow_dispatch' }),
    run(21, commits[1].sha, { ...allPass, mac: 'skipped' }),
    run(22, commits[2].sha, allPass, { scopeStep: 'Run targets=check clip=true' }),
  ];
  const { code, paths, stderr } = await sinceGreen({ commits, runs });
  assert.equal(code, 0, stderr);
  assert.deepEqual(paths.sort(), ['cli/c.js', 'look/d.json', 'score/b.ts']);
  assert.match(stderr, /run 21 at .* mac was skipped/);
  assert.match(stderr, /run 22 at .* no job ran/);
  assert.match(stderr, new RegExp(`base ${commits[0].sha} from workflow_dispatch run`));
});

test('no green run on main: everything', async () => {
  const commits = history(['engine/a.rs'], ['story/b.ts']);
  const runs = [run(30, commits[0].sha, { ...allPass, linux: 'cancelled' }, { conclusion: 'cancelled' })];
  const { code, paths, stderr } = await sinceGreen({ commits, runs });
  assert.equal(code, 1);
  assert.deepEqual(paths, []);
  assert.match(stderr, /no green check\.yml run on main; checking everything/);
});

test('the API failing at any call: everything', async () => {
  const commits = history(['engine/a.rs'], ['story/b.ts']);
  const runs = [run(40, commits[0].sha)];
  for (const failing of [/\/runs$/, /\/jobs$/, /\/compare\//]) {
    const { code, paths, stderr } = await sinceGreen({ commits, runs, failing });
    assert.equal(code, 1, `${failing}: ${stderr}`);
    assert.deepEqual(paths, []);
    assert.match(stderr, /the GitHub API failed: 502/);
  }
});

test('a green run at this commit or after it: everything', async () => {
  const commits = history(['engine/a.rs'], ['story/b.ts']);
  for (const [head, status] of [[commits[1].sha, 'identical'], [commits[0].sha, 'behind']]) {
    const { code, stderr } = await sinceGreen({ commits, runs: [run(50, commits[1].sha)], head });
    assert.equal(code, 1, stderr);
    assert.match(stderr, new RegExp(`is ${status} of`));
  }
});

test('300 or more changed paths, more than the compare lists: everything', async () => {
  const commits = history(['engine/a.rs'], Array.from({ length: 300 }, (_, i) => `story/f${i}.ts`));
  const { code, paths, stderr } = await sinceGreen({ commits, runs: [run(60, commits[0].sha)] });
  assert.equal(code, 1);
  assert.deepEqual(paths, []);
  assert.match(stderr, /lists 300 files/);
});
