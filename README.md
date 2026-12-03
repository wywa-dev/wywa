# while you were out

`npx whileyouwereout` reads the history your coding agents already keep on your machine and plays your year as a short animated story, with a score made from your numbers. It is about what your agents ran while you were out, not what you typed.

```sh
npx whileyouwereout
```

It needs Node 18 or later on macOS, Linux or Windows x64. Installed with `npm install --global whileyouwereout`, it is also the shorter `wywo`. [whileyouwereout.dev](https://whileyouwereout.dev) plays the story on a made-up year.

## What you get

**The story.** A browser tab plays a story of a minute or so: the hours your agents worked without you, when you work and when they do, your longest run, how many agents ran at once and how many were started by other agents, how your year changed month by month, where you stepped in, what your agents built, and a constellation drawn from your busiest day, with a name. Wide windows play in 16:9 at your screen's pixel density, and phones and narrow windows play in portrait. Click or tap the left third of the tab to go back a scene, the right third to go forward, and the middle third to pause. Holding pauses while held, and Space pauses on a keyboard.

**Two clips and three cards.** While the story plays, `wywo` writes these to `~/Downloads/while-you-were-out-<year>/`, with your project names hidden:

| File | |
|---|---|
| `while-you-were-out-<year>.mp4` | 4:5 clip, 1080 × 1350, for Bluesky, LinkedIn, Mastodon and Discord |
| `while-you-were-out-<year>-vertical.mp4` | 9:16 clip, 1008 × 1792, for X, Stories and Reels |
| `-wide.png`, `-story.png`, `-feed.png` | Cards at 1200 × 675, 1080 × 1920 and 1080 × 1350 |

Each clip runs 14 seconds with the score and is at most 19 MB. When the story shows how your year changed, the folder also gets a then-and-now card in the same three sizes. Keep `recap.json` and `story.html` from that folder to yourself: both hold your project names.

**A ready post.** The terminal stays open with keys to share:

| Key | |
|---|---|
| `x` | Open X with the post written, copy the wide card and name the vertical clip |
| `b` | Open Bluesky with the post written, copy the wide card and name the 4:5 clip |
| `c` | Copy the wide card |
| `f` | Show the clip in Finder or your file manager |
| `l` | Make a link |
| `a` | Change the smarter mode |
| `q` | Quit |

The post reads like this, with your numbers:

> While I was out, my agents worked 188 hours without me, 21 at once at their peak.
> My constellation: The Conductor.
>
> What did yours run while you were out? npx whileyouwereout

**A link, only if you ask.** Press `l` or run with `--link`. `wywo` lists the exact files and numbers it would upload (the clip, its first frame, the three cards and the numbers on them) and uploads only after you type `y`. It prints the link and a delete code, once:

```sh
npx whileyouwereout --delete <link> <code>
```

A link expires after a year. Once a post shows the link's preview, X, Bluesky and LinkedIn keep their own copy of the wide card, and deleting the link does not remove those copies.

## Privacy

- `wywo` reads only files already on your machine. Agent homes and T3 Code's database are opened read-only.
- Nothing leaves your machine unless you ask for a link or turn on the smarter mode.
- By default no model reads what you typed. Fixed rules count your prompts and keep none of their text.
- The story page is one file. It makes no network request, and its content security policy, `connect-src 'none'`, blocks every connection.
- When an agent runs `wywo` for you, it prints only file paths. Your numbers stay out of the agent's context, because that context goes to the agent's provider with its next turn. `--numbers` prints them if you want the agent to see them.

### The smarter mode

The smarter mode is off until you say yes. On your first run in a terminal, `wywo` asks while it reads your history, lets you press `v` to see exactly what would be sent, and remembers your answer. It never asks when an agent runs it or when neither `claude` nor `codex` is signed in.

> With the smarter mode on, your own claude or codex reads a summary of your numbers and a sample of your messages. Each message goes back only to the service that already received it. Nothing goes to a service you don't already use.

With it on, your agent writes a line for each scene from that summary of numbers. If you allow it, the summary also names your projects, and a project's name goes only to an agent that worked on it. The agent also judges a sample of about 300 of your messages, to sharpen who wrote what and to estimate how often you corrected an agent. For the sample it returns counts, never your text. Its calls are kept out of your agent history, and the clips, cards and link never carry its lines. `wywo` can't tell when a proxy serves a `claude-` or `gpt-` model name from somewhere else.

`npx whileyouwereout --agent off` turns it off, `--agent claude` or `--agent codex` picks the agent, and `a` changes it in the terminal.

### Check it yourself

- **Cut the network.** On macOS, after one normal run, run it again where any network call kills the process:

  ```sh
  sandbox-exec -p '(version 1)(allow default)(deny network* (with send-signal SIGKILL))' npx --offline whileyouwereout --no-open
  ```

  It still writes the story, the clips and the cards; open `story.html` from the folder it names. On Linux, `make offline-linux` runs the packed command end to end in a network namespace with no way out, on a synthetic history.
- **Read the source.** Two modules open a connection, and each loads only after its own yes: `share-link/client/upload.mjs` makes a link, and `cli/lib/openh264-fetch.js` downloads Cisco's H.264 encoder on Linux. The Rust binaries import no socket functions, which `cli/scripts/measure/symbols.sh` checks.

## Tools and platforms

`wywo` reads the session history these agents keep:

- **Claude Code:** `~/.claude`, every `~/.claude-*` that holds a history, and `CLAUDE_CONFIG_DIR`.
- **Codex:** `~/.codex`, every `~/.codex-*` with sessions, and `CODEX_HOME`.
- **T3 Code:** its database, `~/.t3/userdata/statev2.sqlite` or the one under `T3CODE_HOME`.
- **Pi:** `~/.pi/agent/sessions/`, `PI_CODING_AGENT_DIR`, or the session folder named by Pi's `settings.json` or `PI_CODING_AGENT_SESSION_DIR`, with the subagent sessions in a Pi extension's subagent folders (`state/<extension>/subagents/` under the agent home).

It runs on macOS (Apple silicon and Intel), Linux (x64 and arm64) and Windows (x64). Before each release is published, CI installs it from its packages and runs it on all five, under Node 18. On any other platform `wywo` says so in one line and exits. An agent you run inside WSL keeps its history in that Linux home, so run `npx whileyouwereout` inside WSL to read it.

`--here` plays the clip in the terminal instead of a browser, in Ghostty, Kitty, WezTerm or iTerm2. With no browser and no image-capable terminal, as over SSH, it writes the files and prints their paths.

## Options

| | |
|---|---|
| `--from YYYY-MM-DD`, `--to YYYY-MM-DD` | The period. By default, 1 January to today |
| `--claude-dir DIR`, `--codex-dir DIR`, `--pi-dir DIR` | Also read this home. Repeatable |
| `--session-dir DIR` | Use this folder for Pi sessions |
| `--only-dirs` | Read only the homes given on the command line |
| `--agent claude\|codex\|off` | Use your own agent for the smarter mode, or turn it off |
| `--here` | Play it in this terminal |
| `--no-open` | Write the story without opening the browser |
| `--out-dir DIR` | Where the files go |
| `--link` | Make a link once the files are ready |
| `--delete <link> <code>` | Delete a link you made |
| `--numbers` | Also print the numbers when the output is not a terminal |
| `--openh264 off\|on\|status\|remove` | Linux: Cisco's encoder for the clips, below |

`npx whileyouwereout --help` lists them all, and [cli/README.md](cli/README.md) describes every option and file.

## How the numbers are counted

Fixed rules make every number from timestamps and session records. The definitions live in [engine/README.md](engine/README.md).

- **Working.** A session is working while its records are at most 5 minutes apart, or for up to 60 minutes after a tool call starts.
- **Hours without you.** Clock hours when at least one agent was working and you had not sent a prompt or stopped an agent in the last 5 minutes, in any session. Two agents working the same hour count as one hour. The story gives agent-hours, which add up every session, on a separate line.
- **At once.** The most sessions working at the same moment.
- **Started by agents.** T3 Code's own record decides first. Then structure: subagent files, Codex subagent sessions, and a session whose first message matches what another agent sent. Then fixed rules for machine-written messages. When the rules can't tell, the message is marked uncertain, and the story shows a range.
- **Where you stepped in.** Interruptions come from session records, so they are right in any language.
- **What it built.** Commits, pull requests and test runs come from the commands your agents ran, and files edited from their edits. They are not read from your git history.
- **Your constellation.** The mark comes from your busiest day's sessions and how they started each other. Its name is scored from those measurements, never from your words.

The limits:

- **Presence is a guess.** `wywo` sees you only when you send a prompt or stop an agent. If you watch an agent work for 20 minutes without typing, the last 15 count as without you. A wider window gives fewer hours without you; 5 minutes is the one used.
- **Claude Code keeps 30 days.** It deletes session transcripts after 30 days by default but keeps your prompt history longer, so your prompts can cover the year while your agents' work covers a month. When that happens, every scene that reads agent work says the date it starts from. To keep a full year next time, set `"cleanupPeriodDays": 365` in `~/.claude/settings.json`.
- **Corrections need the smarter mode.** Without it, the story gives no correction number. With it, the number is a range from the sample, such as "14–22%", never an exact count, and none is shown when the sample is too small or the range too wide. Text you pasted counts as yours.
- **The fleet draws at most 500 sessions** on your busiest day and says so when there were more.
- **Nothing is compared with anyone.** There are no leaderboards and no percentiles.

## Linux and Cisco's OpenH264

The clips use H.264, which is patented, and `wywo` never ships an encoder it built itself. On macOS it uses Apple's encoder and on Windows Media Foundation's. On Linux, in a terminal, it asks before downloading Cisco's OpenH264 from Cisco, about 0.6 MB and checked against its SHA-256, because Cisco pays the patent fees only for its own binary. Cisco sees the download request and nothing else. After a yes it keeps the copy and stops asking. Say no and you get the story and the cards without a clip. `npx whileyouwereout --openh264 off` turns it off and stops the question, `--openh264 remove` also deletes the copy, and `--no-download` skips it for one run. When an agent runs `wywo`, it downloads nothing. The Linux clips' sound is MP3, because Linux has no licensed AAC encoder.

## Contributing

Issues and pull requests are welcome at [github.com/whileyouwereout/wywo](https://github.com/whileyouwereout/wywo). Never paste prompts, paths, project names or numbers from a real history into an issue. A synthetic history that shows the problem is the most useful report.

To build and run it from source you need Node 18 or later, [Bun](https://bun.sh) and Rust:

```sh
(cd story && bun install && bun run build)
sh cli/scripts/build.sh
npx --yes --package="$PWD/cli/dist/local/whileyouwereout-0.1.0.tgz" whileyouwereout
```

`build.sh` builds from the last commit, not your working tree. `make check` runs every part's checks on a synthetic home and never reads your own history. Run `lefthook install` once, and the pre-push hook runs the checks for the parts you changed.

Read [AGENTS.md](AGENTS.md) before your first change and [docs/SPEC.md](docs/SPEC.md) before changing what the story says. Each part has its own folder: `engine/` reads the history, `story/` plays it, `render-native/` makes the clips and cards, `score/` makes the sound, `cli/` is the command, and `share-link/` is the link and the home page. Fixtures and tests use synthetic histories only.

## Licence

MIT, in [LICENSE](LICENSE). The typeface, Jost, is under the SIL Open Font License 1.1 in `look/fonts/`. Cisco's OpenH264 is not part of this repo; it comes from Cisco under Cisco's licence, after you say yes.
