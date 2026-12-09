# engine

Reads Claude Code, Codex and Pi sessions, Claude Code and Codex prompt history, and T3 Code's database, and writes one recap matching `schema/recap.ts` v1. Rules only, no model calls, no network. The binary imports no socket symbols (`nm -u`).

## Run

```sh
export CARGO_TARGET_DIR=~/.cache/agent-wrapped/target-engine
cargo build --release
$CARGO_TARGET_DIR/release/wrapped scan \
  [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--tz IANA] \
  [--claude-dir DIR]... [--codex-dir DIR]... [--pi-dir DIR]... [--session-dir DIR] [--t3-db FILE] [--only-dirs] \
  [--import FILE]... [--only-imports] [--salt HEX32] [--out FILE|-]
$CARGO_TARGET_DIR/release/wrapped export \
  [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--from-ms MS --to-ms MS] [--tz IANA] [--salt HEX32] \
  [--claude-dir DIR]... [--codex-dir DIR]... [--pi-dir DIR]... [--session-dir DIR] [--t3-db FILE] [--only-dirs] \
  [--out FILE|-]
$CARGO_TARGET_DIR/release/wrapped validate-export FILE [--salt HEX32]
$CARGO_TARGET_DIR/release/wrapped bounds [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--tz IANA] [--each-day]
cargo test --release
bun scripts/check-schema.ts RECAP.json    # type-checks a recap against schema/recap.ts
```

The default period is 1 January of this year to today, in the machine's time zone (or `--tz IANA` when given). `scan` writes the recap to `~/.cache/agent-wrapped/recap.v1.json` unless `--out` names a file (`--out -` writes to stdout). `export` writes a versioned session export (`schema/export.ts`, mode `0600` when writing a file) with salted hashes and counts for multi-machine merges; `validate-export` checks an export's schema, bounds, allowlisted or redacted model entries, and optional `--salt` without scanning; `bounds` prints the exact UTC epoch-millisecond boundaries (`{"fromMs", "toMs"}`, or per-day array with `--each-day`) from system zoneinfo so callers share the engine's day boundaries. Counts and timings go to stderr, never text. Exit codes are 0 on success, 1 when output cannot be written and 2 for a bad flag, export or rules file.

Flags for checking the engine, not for the command:

- `--no-app-record` reads no T3 database, so structure and rules decide everything.
- `--classification-out FILE` writes one line per session with its ids, kind, deciding tier and rule, the rules-only verdict and T3's, and message counts. No text and no paths.
- `--rules DIR` replaces any of the built-in `rules/*.rules` files.
- `--threads N` and `--quiet`.

## What it reads

**Homes are found, not assumed.** Claude Code homes are `CLAUDE_CONFIG_DIR`, `~/.claude` and every `~/.claude-*` holding `projects/` or `history.jsonl`. Codex homes are `CODEX_HOME`, `~/.codex` and every `~/.codex-*` holding `sessions/`, each read with its `archived_sessions/`. T3 Code's database is `userdata/statev2.sqlite` under `T3CODE_HOME`, read as T3 Code reads it (trimmed, `~` for the home), when that holds one, or else under `~/.t3`; one database is read. `--claude-dir` and `--codex-dir` add a home or a folder of session files, and `--t3-db` names the database. With `--only-dirs` the engine reads only what the flags name. A home found twice is read once.

**Pi.** The default agent home is `~/.pi/agent`. `PI_CODING_AGENT_DIR` moves it. The scan reads its `sessions/` folder and one additional location, chosen from `--session-dir`, `PI_CODING_AGENT_SESSION_DIR` or `sessionDir` in the agent home's `settings.json`, in that order. Relative settings resolve from the current directory. Each `--pi-dir DIR` adds the named home's own sessions or a folder of session files. The disposable and retained headless sessions in a Pi extension's subagent folders count as subagents, whatever the extension is called (its name must be UTF-8, as the command reads it): `state/<extension>/subagents/sessions/sa-*/` and `state/<extension>/subagents/v2/tasks/<task>/session/`. A session file directly in `sessions/`, beside the `sa-*` folders, is not read, and neither is a folder laid out any other way. When several paths reach one physical file, the one kept is an ordinary session path in one of the person's own stores (the agent's `sessions/`, a configured or `--session-dir` store), directly or in one of its project folders, so their own sessions stay theirs; a worker's path ranks as a worker wherever it is reached, and a folder named like a project only counts as one inside such a store; then a retained worker whose registry records its owner (a blank owner counts as none); then one without; then a disposable worker; last a folder named directly by a flag. A retained task's registry record supplies its parent when available. Session folders, encoded working-directory folders and task folders may be symlinks. Each physical session file is read once. The reader accepts Pi’s timestamp-and-id filenames and skips linked files.

Pi's `user` messages go through the authorship rules. Extension messages and the person's `bashExecution` commands contribute no prompts or shipping. A fork starts a new person-initiated session and skips copied entries when its parent file is in the scan. If the parent is missing, the fork supplies the surviving history. Pi can record `aborted` for a timeout or session switch. An abort counts as an interruption when it has no provider error and the person sends the next prompt in the same session, before another assistant response. When T3 Code hosts Pi, the engine uses T3's recorded senders and stop requests. It matches the absolute session-file path. After a move, a missing path can match by filename if exactly one scanned session has that name.

**Session files.** Claude Code writes `projects/**/*.jsonl` with `subagents/`, Codex writes `rollout-*.jsonl` or `.jsonl.zst`, and Pi writes `<timestamp>_<id>.jsonl`. Files last written before `--from` are skipped.

**Shell commands.** Commits, pull requests and test runs come from Claude Code's `Bash` calls, Codex's commands and Pi's `bash` and `powershell` calls. Codex records each command as a tool call in every rollout (`shell` or `container.exec` with a list of arguments, `shell_command` or `exec_command` with a script, a `local_shell_call`), and in paginated history, Codex's default since 0.158, also as a `CommandExecution` item with the call's id. Legacy history, and a legacy rollout Codex migrated to paginated history, has only the call. A command counts once, from its item when there is one, as does an MCP tool call recorded as a call and as an `McpToolCall` item; a command the person ran with `!` (`user_shell`) does not count. A command under a shell is its script (`/bin/zsh -lc`, `pwsh.exe -Command`, `powershell.exe -NoProfile -Command`, `cmd.exe /c`). Inside a script, `cmd /c` and `powershell` or `pwsh` with `-Command` are read through, and `git.exe` and `npm.cmd` are `git` and `npm`. Only the command words are kept.

**Files edited.** The engine reads Claude Code's edit tools, Codex's `FileChange` items and `patch_apply_end` events, and Pi's `edit` and `write` tools. A Codex patch with neither counts the files its `apply_patch` call names, relative ones under the session's folder.

**Prompt history.** Claude Code's `history.jsonl` (`display`, `project`, `sessionId`, `timestamp`) and Codex's (`session_id`, `text`, `ts`). The engine classifies each line as it reads it and keeps only the verdict and fingerprints. It never decodes `pastedContents`. Built-in commands that run locally and reach no model (`/usage`, `/status`, `/clear` and the rest of `[local-commands]` in `rules/claude-code.rules`) and `!` shell lines are not prompts, in history or in transcripts. A history line whose session has a transcript covering its time, within 10 minutes, is that transcript's prompt and is not counted again. So is a line in a session T3 Code recorded. The rest are prompts without a session: they count in `totals.prompts` and `rhythm`, and in no agent-work field. The same authorship rules apply to them, so a history session that opens with a brief counts nothing.

**Claude Code settings.** The engine uses `cleanupPeriodDays` for `sources[].retentionDays`. It defaults to 30 and reports the shortest retention among homes with session files.

**T3 Code's database.** It is opened read-only with `query_only` set, and never copied. The engine reads threads, provider threads, Claude subagents, runs, user-role messages and stop requests, each through an index or a sequential scan of a small table. Messages are fetched in rowid order, and `createdBy` is read from the first kilobyte of each payload through SQLite's blob I/O, so the overflow pages of long agent messages are never read. The text of a message the person sent is read only to run the correction rules on it.

**Git config (local only).** For git checkouts named by sessions, the engine reads `.git/config` (and `commondir` or submodule config for worktrees and submodules) read-only so two clones or worktrees of one repository share one canonical project and file identity. Remote URLs stay local and are never exported (exports carry only salted hashes).

## Who started a session and who wrote a message

Each session is decided by the first of three tiers that settles it, recorded in `decidedBy`.

1. **App record.** T3 Code's thread record: `createdBy` for the session, `createdBy` for each user-role message, stops sent with the app's own reason ("Stopped by user") for interruptions, and the parent from the thread's lineage or its first message's sender. With the record, a session's prompts are the person's messages in it, including steers into agent-started threads. Imported threads say nothing, so they go to the next tiers.
2. **Structure.** Claude subagent files and Codex subagent sources, with their parent. Also a session whose first message is text another session's agent sent through a message tool, matched by its first 160 characters, by the text below a line a harness added on top, by the opening of any of its lines, or exactly when it is under 40 characters and was sent at most 2 minutes earlier. The sender is the parent. Codex `McpToolCall` items count as message tool calls.
3. **Rules,** in `rules/common.rules`, the machine-message rules:
   - harness templates: T3 Code's sender notes, PR-watch updates and delegated-task completions;
   - an orchestrator's brief ("Act as the … agent");
   - a message over 400 words;
   - a status report, which opens with an issue number and carries a commit hash or runs past 300 characters;
   - agent formatting: over 600 characters with 4 bold markers, 8 backticks or 2 commit hashes;
   - a message repeated 3 times in a session (8 words or more), or a template opening 3 sessions (20 words or more);
   - a script client (`claude -p`, `codex exec`) or a `<codex_delegation>` block;
   - a session whose first message arrives at most 10 seconds after another session's agent called a tool that opens or messages a session (`[start-tools]`).

   A session the rules cannot settle because it has no message in the period is `unknown`. In a session started by a person, a message no rule marks is the person's. In a session started by an agent, the first message is an agent's and a later one no rule marks is `uncertain`. Every message of an `unknown` session is `uncertain`. Rules never guess a person.

A message copied into a second session file (a resumed or forked session) counts once. Claude messages are keyed by their uuid. Codex messages are keyed by item id and time, because older Codex numbers items per session (`item-0`, `item-1`).

## Definitions

- **Working.** A session works while its records are at most 5 minutes apart, or 60 minutes after a tool call starts. A stretch with a single instant of records is not work. `minutes` counts wall-clock minutes touched by any session's stretches; `minutesSummed` counts each session's minutes.
- **Presence.** The person is present for 5 minutes (`presenceWindowMinutes`) after each prompt and each interruption, in any session. A minute any part of which falls inside a window is present. Alone minutes are working minutes that are not present; overnight is 00:00 to 06:00.
- **Runs.** A run is one top-level session's stretch with no prompt or stop from the person. It starts at a prompt when the session's records follow it within the gap, otherwise at the next record, and ends at the next prompt, stop or gap. Subagents have no runs of their own; their parent waits on them.
- **At once.** `peakParallel` and `maxParallelByDay` count sessions working at the same instant, on their real stretches.
- **Trust rates** divide by prompts in sessions that still have records.
- **Started by agents.** A session an agent, a harness or a script started: every subagent and every session with a known parent, as the story's lanes and moons count it (`Decision::started_by_agents`). `agentStartedSessions` counts the top-level ones. The Dispatcher is earned by what only an orchestrator does: its "Whole sessions agents started" is `agentStartedSessions` as a share of `sessions`, with no subagents, because Claude Code starts those on its own.
- **Archetypes.** Each of the eight scores is a product or weighted mean of measurements clamped to 0 to 1 against fixed scales in `src/archetype.rs`, with the measurements as evidence labels. One whose tagline the year would contradict scores 0: the Long Haul without a run of two hours, the Long Leash without time alone. A name is earned at 0.15 or above; a tie at the top goes to the archetype whose measurements went furthest past their scales, never to list order. Below the floor, with no agent minutes, or on an exact tie, the year is `open-sky`, whose evidence is its prompts, its active days and, with the records gone, "Agent records: gone". `fixtures/archetype.ts` ports the module, and `fixtures/archetype-cases.json` holds both to the same answers.

## Checks

Measured on 24 November 2026 on a 12-core Apple silicon Mac shared with other builds, on synthetic homes.

| Check | Result |
|---|---|
| Golden fixtures (`tests/golden.rs`): synthetic Claude Code and Codex homes with `history.jsonl`, an expired transcript, local commands, a brief in history, a zstd rollout, a Codex MCP call that starts three sessions (matched under a harness line, matched exactly while short, and by timing), item ids shared across sessions, a `settings.json`, and a T3 database built from `fixtures/t3.sql` with a person-started thread, a delegated thread the person steers, an imported thread, a thread whose session is gone and a message with no session; a Codex home as Codex writes it on Windows (`fixtures/windows/codex`), its commands under `pwsh.exe`, `powershell.exe` and `cmd.exe`; and Codex's legacy history (`fixtures/legacy`), a macOS and a Windows rollout whose commands and patches are only tool calls, and a rollout migrated to paginated history and resumed there, with both | every field matches counts made by hand, with and without the app record; discovery from `HOME`, and with T3's database under `T3CODE_HOME`, gives the same recap as explicit flags |
| Privacy canaries in prompt text, `display`, `pastedContents`, tool output, file contents, assistant text, reminders, summaries, `settings.json` and T3's titles and messages | no marker, no `/Users/` path and no prompt text in the recap or the classification file |
| Unit tests | 45 pass |
| `scripts/check-schema.ts` against `schema/recap.ts` | the fixture recap passes |
| A heavy year from `cli/scripts/measure/gen-heavy.ts`, made as shown below the table: 9,000 Claude Code, Codex and Pi files, 24 GB, every event id unique, and a T3 database with T3's own indexes. Cold, each file's pages dropped first, five runs per build, alternating, 3 December | Apple M6 Mac, 12 cores, APFS, load 10 to 17: 15.8 s (13.5 to 18.8) when files went to the threads in a few large blocks, the largest together, so one thread read the biggest alone at the end; 7.7 s (6.0 to 9.9) with each file its own task; 5.7 s (5.6 to 7.4) with `src/stamp.rs` checking each line's JSON, CPU 24 s against 32 s. Reading every file with 12 `cat`s took 3.9 s. A Linux laptop (i7-13620H, 16 threads, NVMe, `power-saver`): 20.8 s (20.6 to 21.7), 15.5 s (15.2 to 16.0) and 14.6 s (14.5 to 15.7). The recap is the same byte for byte from all three builds on both machines, and every fixture's recap is unchanged |

The heavy year: four shards, then `--finish`, each with the same folder, run id and plan. The folder must be empty or missing. It may sit inside the home folder, but may not be the home folder or a folder that holds it, nor be inside `.claude*`, `.codex*`, `.t3*`, `.pi*` or `.config*` there, whatever the case of those names or the links on the way. `--finish` refuses until every shard has recorded that it finished. Then scan the folder with `--only-dirs` and the four folders it holds:

```sh
out=~/.cache/agent-wrapped/heavy/home   # empty or missing
pids=""
for k in 0 1 2 3; do
  bun cli/scripts/measure/gen-heavy.ts --out "$out" --run heavy-1 --gb 23 --files 9000 --shard $k/4 &
  pids="$pids $!"
done
for p in $pids; do wait "$p" || { echo "a shard failed" >&2; exit 1; }; done
bun cli/scripts/measure/gen-heavy.ts --out "$out" --run heavy-1 --gb 23 --files 9000 --finish
```

Three checks need a real history and were run on one, printing counts and timings only; their numbers stay out of this repo (`AGENTS.md`):

- **Speed.** A cold scan of every home on a large history, with `hyperfine`. Reading is bound by the disk: the threads spend most of the scan waiting on it. T3 Code's database is read on its own thread beside the file scan, so the scan rarely waits for it. `purge` needs a password, so no run is guaranteed cold.
- **Authorship.** Who started each session, by rules alone with T3's record withheld, scored against that record: the SPEC's target, a precision of at least 0.85 for "started by a person", is met. The rules' verdict is the same whether or not the record is read. The person-started sessions the rules read as agents were opened within 10 seconds of an agent's message tool call elsewhere, or began with a long or agent-formatted first message. On messages, the share of agent-written text the rules allow, from rules alone to rules plus uncertain, brackets T3's own share. The rules lose some of the person's steers into agent-started threads, which they mark uncertain.
- **Tokens against ccusage.** `ccusage claude daily` and `ccusage codex daily` with `--offline` over the same period and homes. Claude Code and current Codex homes agree to within a fraction of a percent. The differences:
  - **Claude:** some messages appear in two session files. ccusage counts them twice and the engine counts each message id once. Claude Code logs calls to the advisor model only inside `usage.iterations[]`; the engine adds them under that model.
  - **Older Codex homes:** subagent rollouts there begin with a copy of the parent's history, before the ordinal where the rollout's own history starts. ccusage counts the copy again; the engine skips it, so the engine's totals for such a home are several percent lower. Token events that repeat both the running total and the last call are skipped by both.
  - `input` excludes cache reads, and `reasoning` is part of `output`, for both sources.

**Presence window.** Alone minutes fall as the window grows; 5 minutes (`presenceWindowMinutes`) is the one used.

## Unusual histories

`tests/zoo.rs` generates these histories in temporary homes and runs `wrapped scan` twice on each. The tests check byte-for-byte repeatability apart from `generatedAt` and `engine.scanMs`, validate the recap with `scripts/check-schema.ts`, and check for private canaries and invalid numbers. Each scan has a 10 s limit, with 30 s for the 50,000-file case. Cases 1–5 all exit 0 with valid empty recaps.

| # | Synthetic history | Before | After |
|---:|---|---|---|
| 1 | No agent homes | Empty recap | Empty recap |
| 2 | Empty `.claude/` | Empty recap | Empty recap |
| 3 | Empty Codex `sessions/` | Empty recap | Empty recap |
| 4 | `T3CODE_HOME` without a database | Empty recap | Empty recap |
| 5 | Missing `CLAUDE_CONFIG_DIR` | Empty recap | Empty recap |
| 6 | Empty Claude prompt history | 0 prompts | 0 prompts |
| 7 | One history line | 1 prompt without a session | 1 prompt without a session |
| 8 | One malformed history line amid 100 good lines | 100 prompts | 100 prompts |
| 9 | An 11 MiB history line | 1 prompt | 1 prompt |
| 10 | Invalid UTF-8 in one history line | 1 good prompt | 1 good prompt |
| 11 | UTF-8 BOM before the first history line | Dropped the first prompt | 1 prompt |
| 12 | CRLF history | 2 prompts | 2 prompts |
| 13 | Partial last history line | 1 good prompt | 1 good prompt |
| 14 | Truncated Claude and Codex transcripts | Counted 1 incomplete tool call | 2 good prompts, 0 tool calls, 0 work minutes |
| 15 | Unknown transcript records and fields | 2 prompts in 2 sessions | 2 prompts in 2 sessions |
| 16 | Undated transcript records | Counted 4 prompts using earlier timestamps for 2 | 2 dated prompts in 2 sessions |
| 17 | Out-of-order timestamps | 3 prompts, 5 work minutes | 3 prompts, 5 work minutes |
| 18 | 3 records dated more than 24 hours past scan start | Included future work when the requested period covered it | 2 prompts, 0 input tokens and commits, 1 warning for 3 records |
| 19 | UTC, `+05:30` and `-08:00` | 6 prompts in the same UTC hour | 6 prompts in the same UTC hour |
| 20 | Midnight and DST fall-back in New York | 2 Saturday and 183 Sunday work minutes, 110 alone minutes in Sunday's repeated 01:00 hour | Same day and hour counts |
| 21 | 50-hour session | 3,001 work minutes, 3,000-minute run | 3,001 work minutes, 3,000-minute run |
| 22 | Empty Claude and Codex transcripts | 2 files read, 0 sessions | 2 files read, 0 sessions |
| 23 | 2 sessions copied into 2 more homes | Counted 4 sessions | Counted 2 sessions, 3 prompts, and 1 commit |
| 24 | A project symlink points back to `projects/`, and another points to an existing project | Read 1 transcript | Read 1 transcript |
| 25 | Symlinked project, archive, session date folder and prompt histories | 1 prompt in 1 session | 6 prompts, 4 sessions, 6 files read |
| 26 | Transcript and history with mode `000` | No warning, 3 files listed as read | Read 1 file and warned once about 2 unreadable files |
| 27 | Directory ending in `.jsonl` | Read the 1 transcript inside | Read the 1 transcript inside |
| 28 | 40 levels of folders | Counted the 1 session | Counted the 1 session |
| 29 | Spaces, accented letters and emoji in paths | Counted the 1 session and preserved the project basename | Counted the 1 session and preserved the project basename |
| 30 | 50,000 small transcripts | Counted all 50,000 within 30 s | Counted all 50,000 within 30 s |
| 31 | Codex rollout with just `session_meta` | 1 file read, 0 sessions | 1 file read, 0 sessions |
| 32 | Codex rollout with unknown item types | 1 prompt in 1 session | 1 prompt in 1 session |
| 33 | Codex rollout in `archived_sessions/` | 1 prompt in 1 session | 1 prompt in 1 session |
| 34 | Zstandard-compressed Codex rollout | 1 prompt in 1 session | 1 prompt in 1 session |
| 35 | T3 database under an exclusive transaction | Fell back to rules within 10 s with 1 warning | Fell back to rules within 10 s with 1 warning |
| 36 | T3 table missing expected columns | Fell back to rules and printed 6 lines of SQLite error | Fell back to rules with 1 warning |
| 37 | Corrupt T3 database | Fell back to rules with 1 warning | Fell back to rules with 1 warning |
| 38 | 300 MB Claude transcript | 1 prompt, 1 session, 900 input tokens. First scan 0.300 s, repeat 0.066 s, peak RSS 11.65 MB | Same counts. First scan 0.274 s, repeat 0.082 s, peak RSS 11.67 MB |
| 39 | Claude Code `projects/` symlinked to another folder with a stray `.cache` | 3 prompts, including one from the cache | 2 prompts in 1 session |
| 40 | The default Claude Code home is itself a symlink | Empty recap | 1 prompt in 1 session |
| 41 | A symlink inside a project points to a cache elsewhere in the home | Read 1 transcript | Read 1 transcript |
| 42 | Symlinked Claude Code project with a session, a subagent and stray JSONL files | 5 sessions and 1 subagent | 1 session and 1 subagent, 2 files read |
| 43 | Claude Code `settings.json` symlinked to a file with `cleanupPeriodDays: 365` | 30 days of retention | 365 days of retention |

Codex moves archived rollouts into `archived_sessions/` and compresses rollouts in both active and archived storage as `.jsonl.zst`. The spec includes both directories so the year's recap covers work still on disk, even after the thread is archived. [Codex archive operation](https://github.com/openai/codex/blob/06f334aa4b053023c5b4199dde0ba9c004d64820/codex-rs/thread-store/src/local/archive_thread.rs#L81-L135) · [Codex compression worker](https://github.com/openai/codex/blob/06f334aa4b053023c5b4199dde0ba9c004d64820/codex-rs/rollout/src/compression.rs#L539-L562) · [Codex Zstandard encoder](https://github.com/openai/codex/blob/06f334aa4b053023c5b4199dde0ba9c004d64820/codex-rs/rollout/src/compression.rs#L1069-L1075) · [The engine spec](../docs/SPEC.md#the-engine)

From `engine/`, run the ignored size case with `cargo test --release --locked --test zoo three_hundred_mb_transcript -- --ignored --nocapture`. On macOS it runs the engine through `/usr/bin/time -l` and checks the peak resident set stays below 1 GB.
