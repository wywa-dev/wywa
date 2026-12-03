// The two GitHub API reads the workflows make, with Node alone, so a job can run on a runner without the gh CLI
// (a self-hosted one such as CI_RUNS_ON's need not have it).
//   node scripts/github.mjs changed-files <base> <head>   the paths changed between two commits, one per line;
//                                                         the compare API lists at most 300
//   node scripts/github.mjs checks-passed <sha>           how many runs of check.yml passed at that commit
// env: GITHUB_REPOSITORY, GH_TOKEN, GITHUB_API_URL. Exits 1 with the reason on stderr when the API fails.
const env = process.env;
const root = env.GITHUB_API_URL || 'https://api.github.com';

async function get(path) {
  const res = await fetch(root + path, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${env.GH_TOKEN}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'wywo-ci',
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${res.status} from ${path.split('?')[0]}`);
  return res.json();
}

const [command, ...args] = process.argv.slice(2);
const repo = `/repos/${env.GITHUB_REPOSITORY}`;
try {
  if (command === 'changed-files' && args.length === 2) {
    const { files = [] } = await get(`${repo}/compare/${args[0]}...${args[1]}`);
    for (const f of files) process.stdout.write(`${f.filename}\n`);
  } else if (command === 'checks-passed' && args.length === 1) {
    const { total_count } = await get(`${repo}/actions/workflows/check.yml/runs?head_sha=${args[0]}&status=success&per_page=1`);
    process.stdout.write(`${total_count}\n`);
  } else {
    console.error('usage: node scripts/github.mjs changed-files <base> <head> | checks-passed <sha>');
    process.exit(2);
  }
} catch (e) {
  console.error(`github: ${e.message}`);
  process.exit(1);
}
