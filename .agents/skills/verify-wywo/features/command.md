# The command

`npx whileyouwereout` reads the person's agent history, writes `story.html` and opens it, renders the two clips and three cards, and stays in the terminal. When its output is not a terminal, as when an agent runs it, it asks nothing, opens the tab and prints only the paths of the files it wrote.

## Sub-features

- `command-nontty` with stdout a pipe and stdin empty: exit 0, nothing on stderr, six paths on stdout (the story, three cards, the 4:5 clip and the vertical one), each a file that exists, the tab opened.
- `command-numbers` `--numbers` adds the one-line count and the ready post ending `npx whileyouwereout`.
- `command-link-refused` `--link` without a terminal exits 1 and says nothing was uploaded.
- `command-offline` the built tarball through `npx --yes --offline` runs end to end under the kill-on-network sandbox.
- `command-reads-only-the-home` every scan reads exactly the synthetic home's files.
- `command-sources` with no `--only-dirs`, wywo finds every home itself: Claude Code (two homes), Codex, Pi and T3 Code's database.
- `command-codex-dir` `--codex-dir DIR` adds a Codex home to the scan.
- `command-pi-dir` reads the Pi home on its own, including the workers in a Pi extension's subagent folders.
- `command-recap` `--recap FILE` plays that recap and reads no history.
- `command-from`, `command-to` `--from` and `--to` set the period's ends.

## How to get to it (user POV)

- `npx whileyouwereout` in a terminal or from an agent, from the published package or a local tarball.
- `node cli/bin/wywo.js` from a checkout.

## Driving it with drive-command.mjs

Preconditions: a launched run, doctor passing.

- **Agent's path.** `$S/vw verify exec --run $ID --name command --timeout 900 -- node $S/drive-command.mjs --run $ID` runs `node <clone>/cli/bin/wywo.js --only-dirs --claude-dir <home>/.claude --out-dir <home>/out/command/while-you-were-out-<year>` with stdin `/dev/null`. PASS lines: exit 0, nothing on stderr, six paths that exist inside the output folder, `story.html` carrying the recap and `"clip":"made"`, the `open` stand-in called with `story.html`, and the engine reading only the synthetic home (353 files, 1 home on 24 November).
- **Numbers.** The same with `--no-open --numbers`: the count line (`3,000 prompts · 353 sessions · 1 home · read in 23 ms`) and the post, kept as `post.txt` for the story's share check.
- **Link refused.** `--no-open --link`: exit 1, stderr `--link lists what would upload and asks first, so it needs a terminal. Nothing was uploaded.`
- **Offline.** First the canary: `nc -z 127.0.0.1 9` exits 1 without the profile and is killed by SIGKILL under it. Then `sandbox-exec -p '(version 1)(allow default)(deny network* (with send-signal SIGKILL))' npx --yes --offline --package=<run tarball> wywo ...` with an empty npm cache in the run folder: exit 0, nothing killed, the same six files and checks.
- **Sources and flags.** Each runs `node wywo.js ... --no-open --out-dir <home>/out/command-<name>/...` and reads the recap inlined in `story.html`. Checks: exit 0 with nothing on stderr; the read guard over the homes it was given; and its final check:
  - `sources`: no `--only-dirs`, so the read guard expects all five homes; the recap's `sources` hold `claude-code` with 2 homes, `codex`, `pi` and `t3` with 1 home and sessions each. This is the only drive without `--only-dirs`; `HOME` is the synthetic home and `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `T3CODE_HOME`, `PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR` are removed, so the homes it can find are the run's.
  - `codex-dir`: `--only-dirs --claude-dir <home>/.claude --codex-dir <home>/.codex`; the guard expects the two; `codex` is a source with sessions and `t3` is not.
  - `pi-dir` runs with `--only-dirs --pi-dir <home>/.pi`. The recap has one source and reports subagent sessions.
  - `recap`: `--recap <clone>/fixtures/edge/zero-alone.json`; the page's recap is that file, byte for byte as JSON, and no `recap.json` was written, so nothing was scanned.
  - `from`: `--from <year>-07-01`; `period.from` is that day, `coverage.promptsFrom` is on or after it, and some prompts are left. The engine skips session files last modified before `--from` and reads `history.jsonl` whatever its time, so the read guard counts the same (193 of the generated home's 353 files on 24 November); its first run failed the guard's whole-home count, which is why it does this.
  - `to`: `--to <year>-03-31`; `period.to` is that day and `period.lastActivity` on or before it.
- **Proof.** `captures/command/` holds each run's transcript (`nontty.txt`, `numbers.txt`, `link-refused.txt`, `offline.txt`, `sources.txt`, `codex-dir.txt`, `pi-dir.txt`, `recap.txt`, `from.txt`, `to.txt`) and `post.txt`; the PASS lines above. Seen failing: `drive-command.mjs --run $ID --before` runs the file checks on a fresh output folder before the command runs, and all five fail (no lines on stdout, no recap in the page, no clip state, no tab opened); and runs each flag's command without its flag (`sources` with `--only-dirs --claude-dir <home>/.claude`), where each flag's final check fails.

## Gotchas

- Only the drive sets `HOME` and `--only-dirs`. `node cli/bin/wywo.js` run by hand in your shell reads your real history through the inherited `CLAUDE_CONFIG_DIR` and `~/.claude*`.
- The tab opens only when `canOpenBrowser()` allows it: with `SSH_CONNECTION` or `SSH_TTY` set, the command skips `open` and the opened check fails.
- The kill profile is macOS's `sandbox-exec`; on Linux the drive exits 4, and the proof is cli's container check.
- `cli/scripts/measure/non-tty.sh` and `net-block.sh` check the same things but write fixed `/tmp/wywo-nontty-*` and `/tmp/wywo-netblock-*` paths and port 18765, which a second run or the cli builder would share; the drive keeps their checks with run-scoped paths.
- Each sub-feature renders the clip again: about 10 s each at moderate load.
