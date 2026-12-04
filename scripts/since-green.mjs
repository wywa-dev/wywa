// Prints the paths changed since the last green run of this workflow on main,
// one per line, for the scope job in .github/workflows/check.yml.
//
// A run is green when it succeeded, every job passed except the ones the scope
// job may skip (SCOPED_JOBS), and a job ran the step named STEP. A skipped job
// outside SCOPED_JOBS, such as mac with no runner named, checked nothing. Runs
// whose scope job had no such step scoped against the push before them, so a
// change from a run cancelled while pending may never have been checked.
//
// Exits 1 with the reason on stderr when there is no green run, the API fails,
// the green run's commit is not behind this one, or 300 or more paths changed;
// the caller then checks everything.
// env: GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_WORKFLOW_REF, GH_TOKEN,
//      GITHUB_API_URL, SCOPED_JOBS (job names, space-separated)
import { appendFileSync } from 'node:fs';

const STEP = 'Parts to check';
const TRUNK = 'main';
const MAX_FILES = 300;

const env = process.env;
const repo = env.GITHUB_REPOSITORY;
const head = env.GITHUB_SHA;
const workflow = (env.GITHUB_WORKFLOW_REF || '').split('@')[0].split('/').pop();
const scoped = (env.SCOPED_JOBS || '').split(/\s+/).filter(Boolean);
const api = github(env.GITHUB_API_URL || 'https://api.github.com', env.GH_TOKEN);

function github(root, token) {
  return async (path) => {
    const res = await fetch(root + path, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'wywo-ci',
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`${res.status} from ${path.split('?')[0]}`);
    return res.json();
  };
}

function say(line) {
  process.stderr.write(`since-green: ${line}\n`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `since-green: ${line}\n\n`);
}

function everything(reason) {
  say(`${reason}; checking everything`);
  process.exit(1);
}

function isScoped(name) {
  return scoped.some((s) => name === s || name.startsWith(`${s} (`));
}

function gaps(jobs) {
  const found = [];
  for (const job of jobs) {
    if (job.conclusion === 'success') continue;
    if (job.conclusion === 'skipped' && isScoped(job.name)) continue;
    found.push(`${job.name} was ${job.conclusion || job.status}`);
  }
  const marked = jobs.some((job) => (job.steps || []).some((s) => s.name === STEP && s.conclusion === 'success'));
  if (!marked) found.push(`no job ran "${STEP}", so it scoped against the push before it`);
  return found;
}

async function greenRun() {
  const { workflow_runs: runs } = await api(
    `/repos/${repo}/actions/workflows/${workflow}/runs?branch=${TRUNK}&status=success&per_page=30`,
  );
  for (const run of runs) {
    if (run.conclusion !== 'success' || run.head_branch !== TRUNK) continue;
    const { jobs } = await api(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
    const found = gaps(jobs);
    if (found.length === 0) return run;
    say(`run ${run.id} at ${run.head_sha.slice(0, 7)} succeeded, but ${found.join('; ')}: not a base`);
  }
  return null;
}

try {
  if (!repo || !head || !workflow) everything('GITHUB_REPOSITORY, GITHUB_SHA or GITHUB_WORKFLOW_REF is not set');
  const run = await greenRun();
  if (!run) everything(`no green ${workflow} run on ${TRUNK}`);
  const base = run.head_sha;
  const compare = await api(`/repos/${repo}/compare/${base}...${head}`);
  if (compare.status !== 'ahead') {
    everything(`the last green run, ${run.html_url} at ${base.slice(0, 7)}, is ${compare.status} of ${head.slice(0, 7)}, not behind it`);
  }
  if (!Array.isArray(compare.files) || compare.files.length >= MAX_FILES) {
    everything(`the compare from ${base.slice(0, 7)} lists ${compare.files?.length ?? 'no'} files, and GitHub lists at most ${MAX_FILES}`);
  }
  const paths = [...new Set(compare.files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)))];
  say(
    `base ${base} from ${run.event} run ${run.html_url}; ` +
      `${compare.ahead_by} commit(s) and ${paths.length} path(s) since it, up to ${head.slice(0, 7)}`,
  );
  process.stdout.write(paths.map((p) => `${p}\n`).join(''));
} catch (err) {
  everything(`the GitHub API failed: ${err.message}`);
}
