# while you were away

One local command, `npx wywa`, that reads a person's coding-agent history and plays an animated story of what their agents ran while they were away from the keyboard. Use the full phrase "while you were away" for the product. The npm package and command are both `wywa`. Global installs also provide the `wywo` compatibility alias. Read `docs/SPEC.md` before any work. `schema/recap.ts` is the contract between the engine and the story.

## Real histories are private

The machine you work on may hold a real agent history, yours or someone else's: prompts, code, file contents and personal details.

- Read a real history only through the engine or a script that prints counts, sizes and timings. Never print, log or paste prompt text, paths, project names or file contents from it.
- Never copy anything from a real history into this repo: not into fixtures, tests, snapshots, screenshots, commit messages, READMEs or reports. That includes numbers measured on it; measure on synthetic histories.
- A recap built from real data goes to `~/.cache/agent-wrapped/` only. That folder is outside the repo.
- Fixtures are synthetic. Write them by hand or with a seeded generator (`fixtures/gen.ts`, `cli/scripts/measure/gen-history.ts`).
- Never run another "wrapped" tool on a real history to compare: some upload what they read.
- A shell may point `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `T3CODE_HOME` at a real history. `make` removes all three and runs every check on a synthetic home; the verify skill's `vw` removes them, and its scripts refuse while any is set.

## Working in this repo

- Each part owns its top-level folder (`docs/SPEC.md`, Parts). When several people or agents work at once, each takes its own folders. Stage and commit only your own files, by path (`git commit -m "..." -- <paths>`). Never `git add -A`.
- No AI attribution in commits or files.
- Rust builds go to a folder of your own outside the repo (`CARGO_TARGET_DIR=~/.cache/agent-wrapped/target-<your-folder>`), release profile where you can. Use `bun` for JavaScript. Check `df -h ~` before any step that writes more than 1 GB, and stop if less than 4 GB is free.
- Write no comments that restate the code, and no planning documents. A part's `README.md` says how to run it and what was measured, nothing more.

## Trunk-based development

`main` is the trunk. Every commit on it must build, pass its checks and keep `npx wywa` safe to run. [Public repository](https://github.com/wywa-dev/wywa)

- **Your own checkout.** Work in your own clone or worktree, on a branch made from `origin/main`. Never work in another person's or agent's checkout.
- **Small and often.** Commit one finished step at a time and land it straight away: `git pull --rebase origin main`, then `git push origin HEAD:main` where you may push to `main`, or a pull request from your branch where you may not. A branch for a short experiment, such as a CI change that must run in CI before it lands, lives hours, not days.
- **Before every push.** Run `lefthook install` once per clone; its worktrees share the hook. The pre-push hook (`lefthook.yml` → `scripts/pre-push.sh`) runs `make` for each part the push changes against `origin/main`: `check-engine`, `check-render`, `check-story`, `check-score`, `check-cli`, `check-link`, `check-fixtures` or `check-scripts`. A change to `schema/`, `fixtures/`, the `Makefile`, `scripts/` or `.github/` runs them all (`make check`). A change to the verify skill's scripts (`.agents/`, `.claude/`) runs `make check-verify`, its script tests, and no other part. A push that touches only `docs/` or `*.md` (`EVIDENCE.md` too) skips it. Never bypass it (`--no-verify`, `LEFTHOOK=0`) unless a maintainer says so. lefthook 2.2.2 also skips it, printing "no matching push files", when the commits you push are already on your branch's own remote copy ([lefthook #1612](https://github.com/evilmartians/lefthook/issues/1612)). That is safe only because they passed the gate when that branch was pushed; push to `main` with `HEAD:main` and you never meet it otherwise.
- **Synthetic data only.** `make` sets `HOME` to a synthetic home copied from `engine/fixtures/` and removes `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `T3CODE_HOME`, so no check can find a real history. Run a part's checks through `make`, not by hand in a shell that has those set.
- **Nothing shared between checkouts.** `make` builds Rust into `~/.cache/agent-wrapped/target-check-<id>`, where `<id>` is the first 12 hex digits of the SHA-256 of the checkout's real path, and puts each run's synthetic home and outputs in `~/.cache/agent-wrapped/check-runs/<id>/<time>-<PID>/`; it prints both. Cargo judges freshness by package-relative paths and times, so a target folder shared between checkouts let the gate pass on binaries a sibling compiled. Each checkout keeps its last finished run for debugging, and the next run in any checkout removes the runs and target folder of a checkout whose path is gone. `CARGO_TARGET=<dir>` overrides the target folder; every CI job builds into its own `target-ci-<job>`.
- **After every push.** GitHub `Checks` (`.github/workflows/check.yml`) runs on every push that touches more than docs:
  - `linux`: `make check`, then the command end to end with no network (`make offline-linux`). With the repo variable `CI_SCOPE` set to `changed`, it runs only the parts changed since the last fully green `Checks` run on `main` (`scripts/since-green.mjs`), by the pre-push gate's map (`scripts/affected.sh`), so a run GitHub cancels while pending is covered by the one that replaces it. With no such run, everything runs.
  - `windows`, only when a push changes what it builds or reads: the engine and `wywo-render` built on Windows, the cards, and the clip from Media Foundation, checked with ffprobe, its sound checked against the score with `render-native/scripts/sync.ts`. Exit 4 from `wywo-render clip` fails it.
  - `linux-clip`, on the same pushes: the same through Cisco's OpenH264 binary, downloaded and checked against its SHA-256, with MP3 sound.
  - `mac`: `make check` and the VideoToolbox clip, probed and synced the same way, and `make check-verify` when the push changed `.agents/` or `.claude/`, only when the repo variable `CI_MAC_RUNS_ON` names a macOS runner. A skipped `mac` does not count as passed. A push that changes only the verify skill runs no other job.

  Every job runs on a GitHub-hosted runner unless a repo variable names another: `CI_RUNS_ON` for `scope`, `linux` and `linux-clip` (and release's `plan`, `linux`, `check` and `dry-run`), `CI_MAC_RUNS_ON` for `mac` (unset, `mac` is skipped). Never name a self-hosted runner in a public repo, where a pull request from a fork can run its own code on it, nor one on a machine that holds a real history. Before you hand back, check that your SHA's run passed (`gh run list -c <sha>`).
- **Red trunk.** Run `gh run list -b main -L 1` before starting work. If `main` is red, your next commit fixes it, or you `git revert` the breaking commit. Never stack unrelated work on a red trunk.
- **Unfinished work ships dark.** A user-visible change built over several commits stays off by default, behind an environment variable (`WYWO_TRY_<NAME>=1`) or a CLI flag left out of `--help`, until its last step removes the switch. `npx wywa` with no flags shows only finished work.
- **Repo settings are the maintainers'.** Only maintainers change branch rules, repo variables (`CI_RUNS_ON`, `CI_MAC_RUNS_ON`, `CI_SCOPE`), secrets, runners, collaborators or visibility. If CI routing looks wrong, stop and tell one.

## A shared machine

Checks render video, run Rust builds and drive headless browsers, so several runs at once can push a machine into swap. Every task keeps to these limits:

- At most one headless browser per task at a time. Close it as soon as the capture is done, and check that none is left before you finish.
- No process of yours above 3 GB. If a run's memory climbs with its length, stop it and fix the cause; do not rerun it.
- Give every long command a `timeout`.
- Check `uptime` before a heavy build or capture. If the one-minute load is above 100, wait a few minutes.
- One build at a time per task. No dev server left running when you finish.
