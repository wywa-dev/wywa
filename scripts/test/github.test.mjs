import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../github.mjs', import.meta.url));

/** A stand-in GitHub API: answers `routes` by path and query, 404 otherwise, and records what was asked. */
async function api(routes) {
  const asked = [];
  const server = createServer((req, res) => {
    asked.push({ url: req.url, auth: req.headers.authorization });
    const body = routes[req.url];
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? { message: 'Not Found' }));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const run = (...args) =>
    new Promise((ok) =>
      execFile(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: 'owner/repo', GH_TOKEN: 't0ken' } }, (err, stdout, stderr) =>
        ok({ code: err ? err.code : 0, stdout, stderr }),
      ),
    );
  return { run, asked, close: () => server.close() };
}

test('changed-files prints the paths between two commits, one per line, as gh api compare --jq did', async () => {
  const gh = await api({ '/repos/owner/repo/compare/aaa...bbb': { files: [{ filename: 'scripts/a.sh' }, { filename: 'engine/src/b.rs' }] } });
  try {
    const r = await gh.run('changed-files', 'aaa', 'bbb');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, 'scripts/a.sh\nengine/src/b.rs\n');
    assert.equal(gh.asked[0].auth, 'Bearer t0ken');
  } finally {
    gh.close();
  }
});

test('checks-passed counts the passed Checks runs at a commit, and the API failing fails the step', async () => {
  const gh = await api({ '/repos/owner/repo/actions/workflows/check.yml/runs?head_sha=ccc&status=success&per_page=1': { total_count: 2, workflow_runs: [{}] } });
  try {
    const passed = await gh.run('checks-passed', 'ccc');
    assert.equal(passed.code, 0, passed.stderr);
    assert.equal(passed.stdout, '2\n');
    const missing = await gh.run('changed-files', 'x', 'y');
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /404/);
  } finally {
    gh.close();
  }
});
