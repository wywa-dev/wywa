---
name: verify-wywo
description: Use to prove a change to "while you were out" (`npx whileyouwereout`) works by running it, not only by its tests: the command, the story page in a headless browser, the clip and cards, the terminal player, the optional link and the home page. Builds a committed revision in its own run folder, plays it on a synthetic home, drives each surface and keeps the captures.
---

# Verify while you were out

A **run** is one id, one folder, one build of one committed revision and one synthetic home. Every step names its run with `--run`, so two runs can share one machine. The feature map is [features/README.md](features/README.md): read its `What counts as a pass` before judging anything. PR proof and publishing are in [EVIDENCE.md](../../../EVIDENCE.md).

Shells may start outside the checkout and variables do not survive between tool calls, so start every tool call with these, then the command:

```sh
cd <repo root, the folder holding AGENTS.md and .agents/>; S=.agents/skills/verify-wywo/scripts; ID=<run id>
```

Run every script through `$S/vw NAME` in zsh or bash. The wrapper clears agent home overrides and sets `WYWO_LINK_ENDPOINT=off` and `WYWO_LINK_TEST=1`. The scripts run from this checkout's working tree. The app they drive runs from the run's clone.

## Hazards

Each hazard names the guard that keeps it. The guards fail closed: a run that cannot tell what it would read, write or reach stops with exit 3.

- **A real agent history is private.** The machine a run starts on may hold one, with prompts, code and personal details, and an inherited `CLAUDE_CONFIG_DIR` is the easy way to read it by mistake. Guards: every script refuses while `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `T3CODE_HOME` points outside the run; the app runs with `HOME` set to the run's synthetic home, which carries a marker naming the run, plus `--only-dirs --claude-dir <home>/.claude`; after every scan, the recap's `engine.filesRead` and `homesFound` must equal the counts of the homes the drive gave it, from the marker (`verify.mjs guard --recap [--homes ...]`). One drive, the command's `sources`, passes no `--only-dirs`, to prove wywo finds Claude Code, Codex, Pi and T3 Code by itself: `HOME` is the synthetic home, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `T3CODE_HOME` are removed, and the guard expects all five of its homes. Run the app only through the drive scripts. Never pass `--real` to `story/scripts/*` or `real` to `cli/scripts/measure/ttff.sh`: both read the real history or recap on the machine.
- **Never drive production.** Drives start with links off. The link drive calls `linkGuard` before giving the app its own stand-in at `http://127.0.0.1:<its port>`. The environment guard refuses inherited endpoints other than `off`, and the client accepts only loopback requests with `WYWO_LINK_TEST=1`.
- **Never touch the person's own install or data.** Files: every drive passes `--out-dir` inside the synthetic home, and `exec` and `doctor` fail if anything under `~/Downloads/while-you-were-out-*` changed. Browser, Finder and clipboard: `open`, `osascript` and `xdg-open` are logging stand-ins first on the app's `PATH`; the page's Copy card runs only in headless Chromium, and the share drive checks the system pasteboard's change count did not move. Terminals: never open, drive or screenshot Rex, Ghostty, iTerm2 or any GUI terminal, and never take a screenshot of the screen, because other windows may hold private text; terminal drives use `pty-term.py` and `keys.py` in a pseudo-terminal. `render-native/scripts/rex.sh` and the Rex command in its README are for a person at the screen. The checkout: other agents or people may be editing it, so a run builds a clone of a committed revision, and runs `cli/scripts/build.sh` with `HOME` in the run folder; never run `build.sh` in the shared checkout, where it rewrites `cli/vendor`, `cli/page` and `cli/dist` and empties `~/.cache/agent-wrapped/cli-src`.
- **Kill only what this run started.** Every process the run starts gets a process group of its own, recorded in `<run>/owner.jsonl`. Cleanup stops those groups and any process whose arguments carry the run id (ids are unique, as `verify.mjs id` makes them), never by name.
- **Print no secrets.** Guards name variables, never values. The link's delete token is masked in captures and output. The stand-in needs no credentials.
- **Loopback only.** The link stand-in listens on `127.0.0.1`; doctor reads `lsof` and fails unless the port listens on `127.0.0.1` alone, from the run's own group.
- **No network on the default path.** The offline drive runs the tarball through `npx --offline` inside `sandbox-exec` with a profile that kills a process on its first network use, after a canary shows the profile kills. The story drive blocks and logs every request off the disk and replaces `window.open` with a recorder, so the compose links never reach X or Bluesky.
- **The machine may be shared** (AGENTS.md, A shared machine). One browser per run, held by a lock in `<run>/tmp`; `exec` kills any process of the run above `WYWO_VERIFY_MAX_RSS_MB` (3072); `launch` and `exec` wait while the one-minute load is above 100, then give up with exit 5; `launch` refuses with under 4 GB free; every drive runs under `exec --timeout`.

## Isolation

| Resource | How a run claims it | When it's busy | How it's released | What doctor checks |
| --- | --- | --- | --- | --- |
| Run folder `~/.cache/agent-wrapped/verify/runs/<id>` | named for the id | `launch` refuses, exit 5 | `captures/`, `run.json`, `owner.jsonl` stay; the rest is deleted | `run.json` names the id |
| Clone `<run>/src`, checked out detached at `--rev` (default `main`) | `git clone` of the checkout | new each run | deleted | its HEAD is the built revision, and that is `main` (or `--rev`) now |
| Build: `<run>/buildhome` (build.sh's `HOME`, its `cli-src`), `<run>/npm` | made by launch | new each run | deleted | `wrapped`, `wywo-render` and the tarball have the bytes launch hashed; `node <clone>/cli/bin/wywo.js --version` answers |
| Cargo cache `~/.cache/agent-wrapped/target-verify-wywo`, shared by verify runs | lock folder `~/.cache/agent-wrapped/verify/locks/build` (`mkdir`), held for the build only | waits up to `--build-wait` (1200 s), then exit 5 naming the holder | lock removed after the build; the cache stays | none |
| Synthetic home `/tmp/wywo-verify-<id>` (`/tmp` because `keys.py` accepts only `/tmp/` homes): `.claude` from the generator; `.claude-golden`, `.codex`, `.pi` and T3 Code's `.t3/userdata/statev2.sqlite` from the clone's `engine/fixtures` | made by launch, marker `.wywo-verify.json` with the run id, the file count and each home's (`parts`) | new each run | deleted | the marker names this run; the file count is unchanged; T3's database is there |
| Output folders `<home>/out/<drive>/while-you-were-out-<year>` | fresh per drive | none | deleted with the home | each drive's recap passes the read guard |
| Link stand-in port | first port in `WYWO_VERIFY_PORTS` (18800-18899) whose lock `locks/port-<p>` this run wins, that nothing answers on and that binds on 127.0.0.1 | takes the next port; none left: exit 5 | its group stopped, the lock removed | listens on 127.0.0.1 only, from the recorded group; answers HTTP |
| Link storage `<run>/store` | made by launch | none | deleted | it is inside the run folder |
| Stand-in package `<run>/pkg/slowread` (a copy of the built `cli/` whose engine starts 3 s late) | made by the story drive's reading step, recorded once per engine | remade each time | deleted | none |
| Process groups: story install and build, build.sh, the stand-in, each drive, each browser | `startGroup`, recorded in `owner.jsonl` | none | cleanup: SIGINT, then SIGTERM, then SIGKILL | nothing else of the run is running |
| Headless browser (Playwright Chromium or WebKit), its profile | lock `<run>/tmp/browser`; `TMPDIR=<run>/tmp` puts the profile there | the drive refuses, exit 5 | closed by the drive; cleanup stops its group | none |
| Pseudo-terminals (`keys.py`, `pty-term.py`), the player's frame files, `keys.py`'s stand-ins | inside the drive; files under `TMPDIR=<run>/tmp` | none | exit with the drive; files deleted with `tmp` | none |
| Stand-ins `<run>/shim` and their call logs `<run>/tmp/calls-*` | made by launch | none | deleted | none |
| `story/`'s dev server port 5311 (`strictPort`) | not used: drives open the built file from `file://` | none | none | none |
| Simulators, devices, accounts, test channels | the app has none | none | none | none |
| Read, never owned: bun's install cache, `~/.cargo`, `~/.rustup`, Playwright's browsers, the checkout | read | none | untouched | none |

## Launch

```sh
$S/vw verify id                                  # prints a fresh run id: put it in ID
$S/vw verify launch --run $ID --link             # add --rev REV for another commit
```

Launch refuses unless the guards pass and every prerequisite is on `PATH`: git, Node 20.1 or later, bun, cargo and rustc (rustup), python3, ffmpeg and ffprobe, lsof, sqlite3, and on macOS `sandbox-exec` and `osascript` for the drives. It then makes the synthetic home with the repo's history generator (`bun cli/scripts/measure/gen-history.ts --out <home>/.claude --prompts 3000 --pad 20000`, from the working tree), writes the stand-ins, clones `--rev`, adds the clone's golden fixtures as `.claude-golden` (the Claude sessions T3's records point at), `.codex`, `.pi` and T3 Code's database (`sqlite3 ... < engine/fixtures/t3.sql`), writes the marker, runs `bun install --frozen-lockfile` and `bun run build` in the clone's `story/`, takes the build lock and runs the clone's `cli/scripts/build.sh` with `HOME=<run>/buildhome` (its `target-cli` is a link to the shared cargo cache), hashes the binaries and the tarball into `run.json`, and with `--link` starts `share-link/hosts/local/server.mjs --port <p> --dir <run>/store`. It ends with doctor's checks and exits 0 only when every one passes: that is the usable state.

Measured on 24 November at load 12 to 35: 36 to 117 s, nearly all of it the Rust build; give the tool call a 15-minute timeout. The package version, the tarball's name and the Playwright and browser versions belong to `cli/package.json`, `cli/scripts/build.sh` and `story/package.json`; this skill points at them and copies none, so keep it that way. Logs land in `<run>/captures/launch/`.

When it fails:

- Exit 3 naming `CLAUDE_CONFIG_DIR`: the script ran with `node` instead of `$S/vw`.
- `command not found: env -u ...` (exit 127): a hand-made `$E` variable in zsh, which does not split words. Use `vw`.
- `the build lock ... is held by run <id>`: another verify run is building. It waits up to `--build-wait`; a holder that no longer runs is that run's to clean up.
- `cli/scripts/build.sh failed`: read `<run>/captures/launch/build.log`, then run cleanup.
- `the history generator ... is missing`: `cli/scripts/measure/gen-history.ts` is missing from the working tree; restore it from `main`.

## Doctor

```sh
$S/vw verify doctor --run $ID              # --rev REV when you built a commit other than main
```

Read-only. It checks the guards, that the build is the revision `main` names now and the clone is at it, that the binaries and tarball are the bytes launch hashed, the built CLI's `--version` (`cli/bin/wywo.js`), the synthetic home's marker and file count, `~/Downloads`, and with `--link` that the stand-in's group runs, listens on 127.0.0.1 only and answers HTTP, with its storage in the run folder; last, that nothing else of the run is running. Run it before the first drive, between drives and after anything surprising (after the last drive is optional); never while a drive runs, whose processes it would count as strays. Seen failing: with the stand-in stopped (group gone, nothing listening, no HTTP answer) and stale (built at 2819bb1 after `main` moved to 200214d), 10 of 14; the script tests also see it fail on a home whose marker names another run and on a cleaned-up run. When `main` moves mid-session, either launch a new run or pass `--rev` with the revision you built and say so.

## Drive

Each drive runs under `exec`, which gives it its own process group, the memory watchdog and a timeout, and checks `~/Downloads` afterwards:

```sh
$S/vw verify exec --run $ID --name command  --timeout 900  -- node $S/drive-command.mjs  --run $ID
$S/vw verify exec --run $ID --name story    --timeout 900  -- node $S/drive-story.mjs    --run $ID
$S/vw verify exec --run $ID --name share    --timeout 900  -- node $S/drive-share.mjs    --run $ID
$S/vw verify exec --run $ID --name terminal --timeout 1200 -- node $S/drive-terminal.mjs --run $ID
$S/vw verify exec --run $ID --name link     --timeout 900  -- node $S/drive-link.mjs     --run $ID
$S/vw verify exec --run $ID --name noclip   --timeout 900  -- node $S/drive-noclip.mjs   --run $ID
WEBKIT_PATH=$HOME/Library/Caches/ms-playwright/webkit-2370/pw_run.sh \
  $S/vw verify exec --run $ID --name webkit --timeout 900 -- node $S/drive-story.mjs --run $ID --engine webkit
```

The story feature counts only with both its drives, Chromium and WebKit; each other feature has one. Every drive prints a PASS or FAIL line per check and exits 0 only when it ran checks and none failed. Each feature file in [features/](features/README.md) says what each check proves and how its final check was seen failing; `--before` reruns those final checks where their effect is absent, for when you change a check. `--only` narrows a drive to named sub-features. `--engine webkit` uses Playwright's WebKit at the revision `story/node_modules/playwright-core/browsers.json` names when it is installed; otherwise set `WEBKIT_PATH` in front of `vw`, as above, to one that is (`ls -d ~/Library/Caches/ms-playwright/webkit-*/pw_run.sh`; on 24 November Playwright 1.65.1 wanted 2388 and 2370 worked). A variable written after `--` would be taken for the command. Real Safari is out of reach: `safaridriver --enable` needs admin rights.

Each drive writes a new capture folder, so a rerun keeps the failed run's captures beside it.

Before it starts, `exec` waits while the one-minute load is above 100, for up to `WYWO_VERIFY_LOAD_WAIT_S` (900 s), so one drive can take that wait plus its `--timeout`: up to about 35 minutes on a busy Mac. When the tool call allows less, start the command in the background and wait for its `N/N pass` line and exit code. Times on 24 November, for scheduling only, without the wait, at load 8 to 55 (12 cores): command 33 to 71 s before its five flag drives (each a scan and a clip, about 10 to 20 s more), story 195 to 225 s, WebKit 213 s, share 12 to 37 s and about 15 s more for the no-records recap, terminal 36 to 47 s, link 27 to 38 s before the home page's checks (about 30 s more on 25 November), noclip about 15 s. Above load 12 the story's timing checks can miss; see its feature file.

## Evidence

Captures land in `<run>/captures/<drive>/` beside a `meta.json` holding the run, revision, feature, entry point and load; `--before` runs write to `<drive>-before/`. Open every PNG before you keep it and check it shows the state its name says. Second views of side effects: the recap's engine counts (read guard), `wywo-render`'s own encoder line for the clip, the stand-in's storage listing for the link. Stand-ins, each at a production boundary and named in its feature file: the `open`/`osascript`/`xdg-open` loggers, the `window.open` recorder, the slow-read package (the real engine, started 3 s late), `pty-term.py` for a terminal, and share-link's local host for the link. What none of them shows is listed under `Not mapped yet` and below. For a PR, follow [EVIDENCE.md](../../../EVIDENCE.md).

Unverified until a run on the real target: a real browser opening `story.html`, Finder and the system clipboard; GPU drawing in the person's Chrome or Safari; Rex, Ghostty and iTerm2 painting frames (a person checks these); the Cloudflare Worker at `whileyouwereout.dev`; a real large history's read; Codex and T3 Code at scale, since the synthetic home's are the engine's small golden fixtures (2 sessions each).

## Cleanup

```sh
$S/vw verify cleanup --run $ID
```

Run it after every run, passed or failed, and after a launch that stopped halfway. It reads `owner.jsonl`, stops every recorded group (SIGINT, SIGTERM, SIGKILL in turn) and every process carrying the run id, releases its locks and port, lists each folder the run created, deletes it only when its path carries the run id and it holds no captures, lists them again, reports the captures kept, then lists survivors: processes, listeners on its port, folders and locks. It exits 1 when any survive. Running it twice is safe. The captures, `run.json` and `owner.jsonl` stay in the run folder; the shared cargo cache stays.

## The scripts and their tests

`scripts/verify.mjs` (launch, doctor, guard, link-guard, exec, cleanup), `scripts/lib.mjs` and `scripts/vw` hold every deterministic step; the `drive-*.mjs` files are the feature specs. The story drive's agree check runs `story/scripts/contradictions.mjs` from this checkout, so a run at an older revision is judged by today's rule. Each has `--help`. Exit codes: 0 done, 1 a check or step failed, 2 bad usage, 3 a guard refused, 4 a prerequisite is missing, 5 busy.

```sh
make check-verify
```

The pre-push gate runs `make check-verify`, and only that, for a push that changes `.agents/` or `.claude/` (`scripts/affected.sh`); CI runs it in the `mac` job.

19 tests, 75 to 100 s, against a scratch git repo with a stub build, generator and stand-in, and against media made with ffmpeg. Portability, 24 November: both suites pass in `env -i` bash `--noprofile --norc` from `/` with `PATH` holding only Homebrew, cargo and system folders; through a symlink to `scripts/`, from another folder, with homes under macOS's `/tmp` link. The `ps -A -o pid=,ppid=,pgid=,rss=,args=` call matches BusyBox's output; GNU procps `ps`, Linux `lsof` and the scripts on Linux are not checked. No script calls an API with a quota.
