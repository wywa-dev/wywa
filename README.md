# while you were away

`npx wywa` reads the history your coding agents already keep on your machine and plays your year as a short animated story, with a score made from your numbers. It shows what your agents ran while you were away from the keyboard.

![Sample wide card for a made-up year: The Conductor, 188 hours without you, 21 agents at once](share-link/home/wide.png)

```sh
npx wywa
```

For a global install, run `npm install --global wywa`, which also provides `wywo` as an alias. The project site is [whileyouwereaway.dev](https://whileyouwereaway.dev).

## What you get

**The story.** A browser tab opens right away with a reading screen while `wywa` scans your history. Once the scan finishes, it plays a short story, usually 70–100 seconds long. It shows the hours your agents worked without you, when you work and when they do, your longest run, how many agents ran at once and how many were started by other agents, how your year changed month by month, where you stepped in, what your agents built, and a constellation drawn from the day the most agents ran at once, with a name. Wide windows play in 16:9 at your screen's pixel density, and phones and narrow windows play in portrait. Click or tap the left third of the tab to go back a scene, the right third to go forward, and the middle third to pause. Holding pauses while held. On a keyboard, press Space to pause, Left and Right arrows to skip scenes, `m` to mute, `f` for fullscreen, `h` to hide personal text, and `r` to replay.

**Two clips and three cards.** While the story plays, `wywa` writes share files to `~/Downloads/while-you-were-away-<year>/`, or `~/while-you-were-away-<year>/` when there is no Downloads folder, with your project names hidden. On Linux it uses your XDG downloads folder.

| File | Description |
|---|---|
| `while-you-were-away-<year>.mp4` | 4:5 clip at 1080 × 1350 and 60 fps, for Bluesky, LinkedIn, Mastodon and Discord |
| `while-you-were-away-<year>-vertical.mp4` | 9:16 clip at 1008 × 1792 and 30 fps, for X, Stories and Reels |
| `while-you-were-away-<year>-wide.png` | Wide card at 1200 × 675, for posts and link previews |
| `while-you-were-away-<year>-story.png` | Portrait card at 1080 × 1920 |
| `while-you-were-away-<year>-feed.png` | Feed card at 1080 × 1350 |

Each clip runs 14 seconds with the generated score and stays at or under 19 MB. When the story shows how your year changed, the folder also gets a then-and-now card in the same three sizes. Keep `recap.json` and `story.html` from that folder to yourself, because both hold your project names.

**A ready post.** The terminal stays open so you can share with these keys.

| Key | Action |
|---|---|
| `x` | Open X with the post written (asks once before uploading a preview card) |
| `b` | Open Bluesky with the post written (asks once before uploading a preview card) |
| `c` | Copy the wide card to the clipboard |
| `f` | Show the default clip in Finder or your file manager, or the cards when there is no clip |
| `l` | Make a share link |
| `t` | When serving over SSH with Tailscale running, switch from loopback to your tailnet address |
| `p` | When serving over SSH in a terminal that can draw images, play the clip in this terminal instead |
| `o` | Open the story in your browser locally, or copy the served URL via OSC 52 over SSH |
| `a` | Change agent notes |
| `?` | Reprint the key menu |
| `q` | Quit |

The post uses your numbers.

> While I was AFK, my agents worked 188 hours without me, 21 at once at their peak.
> My constellation: The Conductor.
>
> What did yours run while you were away? npx wywa

The first time you press `x` or `b` in a run, `wywa` asks once before uploading a preview card (`y` uploads the wide card and the 3 numbers in your post and prints a delete command; `n` or Enter opens the post without uploading so you can attach the card yourself). Later posts in the same run reuse your answer and any preview link already made. If you already made a full share link in that run, the post uses it. If the terminal can't make a link, it says so and opens the post with the card ready to attach.

The story's post buttons follow the same rule while the terminal is open: they reuse your terminal answer, or ask the same question once inline before uploading. If the terminal has closed and the post doesn't open, use **Copy card and open post** to paste the card shape you picked.

**An optional share link.** A full share link is made only after a keypress in a terminal (press `l` or run `npx wywa --link`) or an explicit `npx wywa --link --yes`. In a terminal, `wywa` summarises what would upload, lets you press `v` to inspect every file and number in a pager, and waits for `y`. With `--link --yes`, in a terminal it prints the exact list; without one, the relay summary names what was uploaded and uploads the exact same files and numbers without prompting.

## Agents and platforms

`wywa` reads session history from nine coding agents: Claude Code, Codex, Pi, Oh My Pi, T3 Code, Cursor, Gemini CLI, OpenCode and Antigravity.

- **Claude Code.** `~/.claude`, every `~/.claude-*` folder holding `projects/` or `history.jsonl`, and `CLAUDE_CONFIG_DIR`.
- **Codex.** `~/.codex`, every `~/.codex-*` folder holding `sessions/`, and `CODEX_HOME`, including `archived_sessions/`.
- **Pi.** `~/.pi/agent/sessions/`, `PI_CODING_AGENT_DIR`, or the session folder named by `--session-dir`, `PI_CODING_AGENT_SESSION_DIR` or `sessionDir` in `settings.json`, plus archive folders (`sessions-archive-*`) and extension subagent folders under `state/<extension>/subagents/`.
- **Oh My Pi.** `~/.omp/agent/sessions/` (along with archive and extension subagent folders under `~/.omp/agent/`), scanned automatically when `PI_CODING_AGENT_DIR` is not set.
- **T3 Code.** Its SQLite database at `~/.t3/userdata/statev2.sqlite` or under `T3CODE_HOME`, opened read-only.
- **Cursor.** Its SQLite database at `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb` (macOS), `~/.config/Cursor/User/globalStorage/state.vscdb` (Linux), or `%APPDATA%\Cursor\User\globalStorage\state.vscdb` (Windows), opened read-only.
- **Gemini CLI.** Session JSON files under `~/.gemini/tmp/*/chats/session-*.json`.
- **OpenCode.** Its SQLite database at `$XDG_DATA_HOME/opencode/opencode.db` or `~/.local/share/opencode/opencode.db`, opened read-only.
- **Antigravity.** Conversation transcripts under `~/.gemini/antigravity-acp`, `~/.gemini/antigravity-cli`, `~/.gemini/antigravity`, and `~/.t3/userdata/providers/antigravity` (or under `T3CODE_HOME`).
- **Git remotes (local only).** For git checkouts referenced by your sessions, `wywa` reads `.git/config` (and `commondir` / submodule config for worktrees and submodules) read-only to read remote URLs for project and file identity. Remote URLs stay local and are never exported or uploaded (exports carry only salted hashes).

**Requirements.** Node 18 or later on macOS on Apple silicon or Intel, Linux on x64 or arm64, or Windows on x64. On any other platform, `wywa` prints the supported platforms in one line and exits with code 1. Agents you run inside WSL keep their history in that Linux home, so run `npx wywa` inside WSL to read them.

**Remote viewing and Tailscale.** When no browser can open on this machine (over SSH, Linux without a display, a container, or Codespaces), `wywa` serves the interactive story itself over HTTP with a fresh unguessable `?t=<token>` URL (requests without the token receive an empty 404). Over SSH, when `wywa` can confirm the SSH client is on the same Tailscale network, it serves directly on your tailnet IP straight away (`q` stops it); otherwise it binds to loopback (`127.0.0.1`), never `0.0.0.0`, and shows the ways to watch (`t` for Tailscale when running, the `ssh -N -L` tunnel command, or `scp` to copy `story.html`). Over SSH in a terminal that answers the Kitty graphics or iTerm2 image query, `wywa` also offers `p` to play the clip in the terminal instead, the same as `--here`; if the terminal cannot draw images, no prompt is shown, and without a TTY nothing changes. `wywa` never runs `tailscale serve` or `funnel`.

**Several machines in one story.** Pass `--host DEST` (repeatable; accepts `user@host`, IPv4, bare IPv6 like `fd7a:...` or `fe80::1%en0`, and `ssh://user@[v6]:port`) to include remote machines over SSH, such as `npx wywa --host laptop --host devbox`. On each named host, `wywa` runs `--export -` over SSH (wrapped in `sh -c`) with your exact local epoch window (computed via `wrapped bounds` from system zoneinfo, honouring `--tz` when given) and a fresh per-run salt, streams back a versioned session export (`schema/export.ts`) with no message text or file paths, validates each host's export individually (skipping incompatible hosts without aborting the merge), and merges sessions in the engine: sessions duplicated across machines count once, concurrent agents across machines count as parallel, and prompts on any machine count as presence. Git repositories (from session metadata or `.git/config` on disk) key projects and edited files by their remote identity so clones of the same repo merge cleanly across machines—and two clones of one repo on one machine merge cleanly too. Non-git folders key relative to `~` so `~/code/notes` merges across `/Users/...` and `/home/...`, while a non-git folder stored in a different place under home stays split. Plain Linux scans and pure-Linux merges preserve letter case and Unicode normalization so distinct files such as `Foo.ts` and `foo.ts` never collapse on Linux; when a merge includes any case-folding OS (macOS or Windows), file, `dir:`, and `runtime:` keys NFC-normalise and fold full Unicode case across the merged recap so mixed-case or composed/decomposed paths such as `README.md` or `Café.md` deduplicate cleanly across macOS/Windows and Linux (non-forge self-hosted git remotes still preserve their case). Recognised public model IDs (by vendor family, numeric version, published variant/codename grammar, and exact catalog entries) export by name; any private, custom, or unlisted model is exported as `{family, version?, salted id}` so per-model session/token counts and `timeline.generations` stay exact under a generic label (such as `Claude (unlisted)`, `GPT 5.6 (unlisted)`, or `a local model`), while a plain local scan with no imports leaves model IDs untouched. A private alias that is one ordinary word in a vendor's codename slot (such as `gpt-4o-acme`) looks like a public codename and exports by name. Cases that still split: checkouts with different `origin` remotes (such as a fork vs upstream), remotes with non-default ports (such as `ssh://host:2222/...` vs `https://host/...`), relative local remotes across machines (`../origin.git`), git `url.<base>.insteadOf` rewrites or SSH config host alias remotes, a deleted checkout on one machine with no recorded remote URL, and a deleted `~/.t3/worktrees/<repo>/<task>` worktree with no T3 database record. When a wider export is clipped to a narrower scan window on import, `coverage.truncatedRecords`, `coverage.partial` from oversized records, and `engine.homesFound` still reflect the exported period. `wywa` never connects to hosts you did not name (`--list-hosts` prints Tailscale peers as suggestions without connecting). The story and cards note the machine count without naming any host. Agent notes still read only this machine's history. If you write an export to disk with `--export FILE`, keep it private like `recap.json` (it is written `0600` and still holds your project labels and activity records; it is for merging across your own machines, not for sharing). When merging files manually with `--export FILE` and `--import FILE`, pass the same 32-hex `--export-salt` on each export and on the merging scan so project and file hashes match (mismatched salts exit with code 2). Exporting or importing stores a random hex ID (never a hostname) in `~/.config/wywo/machine-id` (mode `0600`) so importing your own machine's export never inflates the machine count; plain scans never write this file.

**Video encoding by platform.** `wywa` never ships a self-compiled H.264 encoder. On macOS it uses Apple's VideoToolbox and AudioToolbox. On Windows it uses Media Foundation; Windows N editions without the Media Feature Pack get the story and cards with one line naming the missing pack. On Linux in a terminal, `wywa` asks before downloading Cisco's OpenH264 2.7.0 binary directly from `ciscobinary.openh264.org`, about 0.6 MB. It checks the SHA-256 hash and keeps the binary in `~/.cache/wywo/openh264` so later runs do not ask again. Cisco sees only the download request. Say no and you still get the story and cards without clips. Control it with `--openh264 off`, `on`, `status`, or `remove`, or skip it for one run with `--no-download`. When an agent runs `wywa`, it downloads nothing. Linux clips use MP3 sound because Linux has no licensed AAC encoder.

## Privacy

- `wywa` reads only files already on your machine. Agent homes and T3 Code's database are opened read-only.
- Nothing leaves your machine unless you approve a post preview, approve a share link or turn on agent notes. On Linux, `wywa` can download the video encoder with your permission.
- Posting with a preview card asks first and uploads only the wide card, the 3 numbers in your post, the year and the constellation. The card also shows the activity ring and may show a second number and when partial records start. It contains no personal text.
- By default no model reads what you typed. Fixed rules count your prompts and keep none of their text.
- `story.html` is one self-contained file. Its content security policy uses `connect-src 'none'` to block script connections. The post buttons can open a tab through the running command's local listener, which handles the upload and redirects to X or Bluesky.
- When an agent runs `wywa` for you, stdout is not a terminal, so `wywa` asks nothing and prints a plain-text relay summary (or one `wywa.result/2` JSON document with `--json`, which never opens a browser unless `--open` is also passed). Your numbers stay out of the agent's context and do not travel to the agent's provider on its next turn. Pass `--numbers` if you want the agent to see them.

### Agent notes

Agent notes are off until you say yes. On your first run in a terminal with Claude Code or Codex signed in, `wywa` asks up front while it scans, lets you press `v` to inspect every request it would send, and remembers your answer. It never asks when an agent runs `wywa` or when neither Claude Code nor Codex is signed in.

> With agent notes on, your own Claude Code or Codex reads a summary of your numbers and a sample of your messages. Each message and session dossier goes only to the service your agent is set up to use now, and never to a proxy or a service you haven't set up. Where wywa can't verify that service, it sends your agent no messages and no dossier.

With it on, your agent writes a line for each scene from that summary of numbers and from its own session dossier: the stretches it worked while you were away, its busiest moments, the times you stopped it with what you typed just before and after, your projects with it, and how your early and late prompts open. A line drawn from the dossier names that agent, since it counts that agent's sessions alone. Each agent is sent only sessions recorded under the home its own call uses (`~/.claude` or `CLAUDE_CONFIG_DIR`, `~/.codex` or `CODEX_HOME`), never another home's, such as a proxy profile's. If you allow project details, the summary also names your projects, stacks, tool mix and shipping counts, and each project name goes only to an agent that worked on it. Your agent also judges a sample of about 600 user messages, with the preceding assistant reply as context, to refine who wrote what and estimate how often you corrected an agent. It returns counts and ranges, never your text. `wywa` runs those calls with session and history persistence turned off so they stay out of your agent history, and the clips, cards and share link never carry agent lines. `wywa` cannot tell when a proxy serves a `claude-` or `gpt-` model name from another service.

The terminal's summary then gives agent notes one line, such as `Agent notes  on with Claude Code: notes and ranges written`, once your agent is done, or `off`. A run that never offered agent notes has no such line.

Run `npx wywa --agent off` to turn them off, `--agent claude` or `--agent codex` to pick the agent, or press `a` in the terminal. Pi sessions stay on your machine unless you run `--pi-route family`, which sends each to the agent whose models it used.

### Share links

A full share link is made only after a keypress in a terminal (`l` or `npx wywa --link`) or an explicit `npx wywa --link --yes`. Both list and upload the exact same files and numbers: the default clip, the clip's first frame as a JPEG poster, the three cards, and a small JSON object with the numbers shown on the link page. It uploads nothing from your history, no project names, no `recap.json`, no then-and-now cards, and no agent lines. Without `--yes`, nothing uploads until you type `y`.

When upload finishes, `wywa` prints the link on `whileyouwereaway.dev` and a delete command. Save the command to keep the code, which appears only once.

```sh
npx wywa --delete <link> <code>
```

Full share links and card preview links expire automatically after 365 days. Once a post unfurls on X, Bluesky or LinkedIn, those platforms keep their own cached copy of the wide card, and deleting the link does not remove their cache.

### Check it yourself

- **Run with the network blocked.** On macOS, after one normal run, run `wywa` without terminal input or agent notes. The sandbox kills any process that attempts to use the network.

  ```sh
  sandbox-exec -p '(version 1)(allow default)(deny network* (with send-signal SIGKILL))' npx --offline wywa --no-open --agent off </dev/null
  ```

  It still writes `story.html`, the clips and the cards. On Linux, `make offline-linux` runs the packed command end to end on a synthetic history inside a network namespace with no routes.
- **Inspect the network code.** `share-link/client/upload.mjs` uploads post previews and creates or deletes share links. `cli/lib/openh264-fetch.js` downloads Cisco's OpenH264 on Linux with your permission. The macOS Rust binaries import no socket functions, verified by `cli/scripts/measure/symbols.sh`.

## Options and keys

The terminal keys are listed under [What you get](#what-you-get).

Common command-line options:

| Option | Effect |
|---|---|
| `--from YYYY-MM-DD`, `--to YYYY-MM-DD` | Period to read. Defaults to 1 January of the end date's year through today |
| `--tz IANA` | Time zone for day boundaries (default: this machine's time zone) |
| `--claude-dir DIR`, `--codex-dir DIR`, `--pi-dir DIR` | Also read this agent folder. Repeatable |
| `--session-dir DIR` | Use this folder for Pi sessions |
| `--only-dirs` | Read only the folders given on the command line |
| `--host DEST` | Also read this remote machine over SSH and merge at session level. Repeatable |
| `--list-hosts` | List Tailscale peers as `--host` suggestions without connecting |
| `--export FILE\|-`, `--import FILE` | Write or merge a private session export for your own machines (like `recap.json`, not for sharing) |
| `--export-salt HEX32` | Shared 32-hex salt when manually exporting and importing files across machines (`--host` coordinates this automatically) |
| `--serve[=loopback\|tailnet]` | Serve the story over HTTP with a fresh token URL (`loopback` default, or `tailnet`) |
| `--serve-timeout SECS` | Seconds to keep serving when stdout is not a terminal (default 300) |
| `--agent claude\|codex\|off` | Pick the agent for agent notes, or turn them off |
| `--pi-route direct\|family\|off` | Where agent notes may send Pi sessions; `direct` (the default) sends none today |
| `--here` | Play the clip in this terminal instead of a browser tab |
| `--no-open`, `--open` | Don't open a browser, or open one even with `--json` |
| `--json` | Emit one `wywa.result/2` JSON document on stdout (also covers `--list-hosts`, `--openh264`, `--export FILE`, `--delete`, failures and signals); never asks and never opens a browser unless `--open` is passed (`--help` and `--version` stay plain text) |
| `--no-color`, `NO_COLOR` | Plain text without ANSI colours |
| `WYWA_NO_PROGRESS=1` | Silence progress lines on stderr |
| `--out-dir DIR` | Folder where files are written |
| `--recap FILE` | Play an existing recap file instead of scanning history |
| `--link` | Make a share link once the share files are ready |
| `--yes` | With `--link`, upload the exact same link payload without prompting (works without a terminal too) |
| `--delete <link> <code>` | Delete a share link using its delete code |
| `--numbers` | Also print the numbers in non-TTY / `--json` output |
| `--openh264 off\|on\|status\|remove` | Linux: control Cisco's OpenH264 encoder |
| `--no-download`, `--yes-download` | Linux: skip OpenH264 downloads, or download without asking |
| `--verbose` | Print raw SSH errors and the renderer's own reasons when a clip is not made |

Exit codes:

| Code | Meaning |
|---|---|
| `0` | Story made. Skipped machines and a missing clip are warnings |
| `1` | Failed |
| `2` | Bad flags or arguments |
| `3` | No coding-agent history in the period |
| `4` | Another `wywa` run holds the output folder |
| `130` / `143` / `129` | Stopped by Ctrl-C / `SIGTERM` / `SIGHUP` |

Run `npx wywa --help` for common options, `npx wywa --help all` for every option, or read [cli/README.md](cli/README.md) for the full CLI and file reference.

## How it works

A Rust engine (`engine/`) reads timestamps and session records with fixed rules and writes one recap matching `schema/recap.ts`. The browser page (`story/`) renders the animated story from that recap in WebGL with CPU-rasterised type and a procedural audio score (`score/`). A native Rust renderer (`render-native/`) draws the clips, cards and terminal playback using the same palette and point sizes in `look/constellation.json`, with no browser or ffmpeg required.

Key definitions, documented in full in [engine/README.md](engine/README.md):

- **Working.** A session is working while its records are at most 5 minutes apart, or for up to 60 minutes after a tool call starts.
- **Hours without you.** Clock hours when at least one agent was working and you had not sent a prompt or stopped an agent in the last 5 minutes, in any session. Two agents working the same hour count as one hour. Read as text also gives the year's agent hours added up over every session.
- **At once.** The most sessions working at the same moment.
- **Started by agents.** T3 Code's own record decides first. Then structure: subagent files, Codex subagent sessions, and a session whose first message matches what another agent sent. Then fixed rules for machine-written messages. When the rules can't tell, the message is marked uncertain, and the story shows a range.
- **Where you stepped in.** Interruptions come from session records, so they are right in any language.
- **What it built.** Commits, pull requests and test runs come from the commands your agents ran, and files edited from their edits. They are not read from your git history.
- **Your constellation.** The mark comes from the sessions of the day the most agents ran at once, and how they started each other. Its name is scored from those measurements, never from your words.

Limits to keep in mind:

- **Presence is a guess.** `wywa` sees you only when you send a prompt or stop an agent. If you watch an agent work for 20 minutes without typing, the last 15 count as without you. A wider window gives fewer hours without you; 5 minutes is the one used.
- **Claude Code keeps 30 days.** It deletes session transcripts after 30 days by default but keeps your prompt history longer, so your prompts can cover the year while your agents' work covers a month. When that happens, every scene that reads agent work says the date it starts from, and the date each tool's own records start. To keep a full year next time, set `"cleanupPeriodDays": 365` in `~/.claude/settings.json`.
- **Corrections need agent notes.** Without them, the story gives no correction number. With them, the number is a range from the sample, such as "14–22%", never an exact count, and none is shown when the sample is too small or the range too wide. Text you pasted counts as yours.
- **The fleet draws at most 500 sessions** on the day the most agents ran at once, and says so when there were more.
- **Nothing is compared with anyone.** There are no leaderboards and no percentiles.

## Building from source and contributing

Issues and pull requests are welcome at [github.com/wywa-dev/wywa](https://github.com/wywa-dev/wywa). Never paste prompts, paths, project names or numbers from a real history into an issue; a synthetic history that reproduces the problem is the best report.

To build and run from source, you need Node 18 or later, [Bun](https://bun.sh) and Rust:

```sh
(cd story && bun install && bun run build)
sh cli/scripts/build.sh
version=$(node -p 'require("./cli/package.json").version')
npx --yes --package="$PWD/cli/dist/local/wywa-$version.tgz" wywa
```

`cli/scripts/build.sh` builds from `HEAD`, not uncommitted files in your working tree.

Repository layout:

- `schema/` defines the v1 recap contract (`recap.ts`).
- `engine/` is the Rust scanner that reads agent homes.
- `story/` builds the single-file browser story.
- `look/` holds the shared constellation palette, point sizes and fonts.
- `render-native/` is the Rust renderer for clips, cards and terminal playback.
- `score/` generates the procedural score in TypeScript.
- `cli/` is the `wywa` npm package and command.
- `share-link/` is the hosted site and optional share-link service.
- `fixtures/` and `copy/` hold synthetic recaps, edge-case generators and archetype copy.

Run `make check` to run all test suites on a synthetic home without touching real agent histories. Run `lefthook install` once to enable the pre-push hook for changed parts. Before each release, CI installs the packed packages and runs `wywa` on all five supported platforms under Node 18. Read [AGENTS.md](AGENTS.md) before your first change and [docs/SPEC.md](docs/SPEC.md) before changing what the story shows.

## Licence

MIT, in [LICENSE](LICENSE). The typefaces Jost (`look/fonts/Jost-OFL-1.1.txt`) and Instrument Serif (`share-link/home/fonts/InstrumentSerif-OFL.txt`) are under the SIL Open Font License 1.1. Cisco's OpenH264 is not part of this repository. On Linux, `wywa` downloads it from Cisco under Cisco's licence (`cli/OPENH264-LICENSE.txt`) only after you say yes. OpenH264 Video Codec provided by Cisco Systems, Inc.
