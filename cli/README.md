# while you were away

Your coding agents keep a history on your machine. `npx wywa` reads it and plays a short animated story in your browser: what your agents ran while you were away from the keyboard. While the story plays, it makes two 14-second clips and three cards for sharing, and stays in your terminal with keys to post them.

By default, `wywa` keeps your history and recap on your machine. You can approve an upload to [make a full share link](#sharing-links) or turn on [agent notes](#agent-notes). On Linux, `wywa` asks before downloading [Cisco's H.264 encoder](#the-clip-on-linux-ciscos-openh264) to make the clips.

```sh
npx wywa
```

It reads Claude Code, Codex, Pi, Oh My Pi, T3 Code, Cursor, Gemini CLI, OpenCode and Antigravity. It needs Node 18 or later on macOS (Apple silicon or Intel), Linux (x64 or arm64) or Windows (x64). Anywhere else it says so in one line, such as `wywa: while you were away doesn't run on Windows arm64 yet.`, and exits 1.

[Source on GitHub](https://github.com/wywa-dev/wywa)

## What happens

1. It finds your agent homes and opens `story.html` in your browser at once. While it reads them, the tab shows a reading screen: your agent homes lighting up and their history streaming in. A large history takes a few seconds.
2. When the read is done it prints one line, prompts, sessions, homes and how long the read took, and writes your numbers into the same `story.html`. The tab notices within a fifth of a second and the story begins there, with no reload. The page is one file. Its content security policy blocks script connections. The post buttons can open a local tab that the CLI redirects to compose.
3. A moment after the story starts, it makes the clips and the cards. They are made with your project names hidden. On Linux, it first asks whether to download Cisco's OpenH264 for the clips, unless a checked copy is already there. Where this machine cannot make the clip, `wywa` says why in one line, makes the cards and the story anyway, and the story and the keys below then offer cards and card preview links. On Linux that line is in `wywa`'s words and names what to do, such as `Cisco's OpenH264 is off. Turn it on with npx wywa --openh264 on.`; `--verbose` adds the renderer's own reason. Elsewhere it is the renderer's reason.
4. It stays open with these keys:

| Key | |
|---|---|
| `o` | Open the story in your browser locally, or copy the served URL to your clipboard via OSC 52 over SSH |
| `c` | Copy the wide card to the clipboard |
| `f` | Show the default clip in Finder or your file manager, or the cards when there is no clip |
| `x` | Open X with the post (asks once before uploading a preview card) |
| `b` | Open Bluesky with the post (asks once before uploading a preview card) |
| `l` | Make a link with the default clip and cards when links are enabled |
| `t` | When serving locally with Tailscale running, switch to serving on your tailnet IP |
| `p` | When serving over SSH in a terminal that can draw images, play the clip in this terminal instead |
| `a` | Change agent notes |
| `?` | Reprint the key menu |
| `q` | Quit |

The post it writes is the same one the story's last card offers:

> While I was AFK, my agents worked 188 hours without me, 21 at once at their peak.
> My constellation: The Conductor.
>
> What did yours run while you were away? npx wywa

## Options

| | |
|---|---|
| `--from YYYY-MM-DD`, `--to YYYY-MM-DD` | The period. The end defaults to today and the start to 1 January of the end date's year |
| `--tz IANA` | Time zone for day boundaries (default: this machine's time zone) |
| `--claude-dir DIR`, `--codex-dir DIR`, `--pi-dir DIR` | Read another home for that source. Repeatable |
| `--session-dir DIR` | Use this folder for Pi sessions |
| `--only-dirs` | Read only the specified agent homes and session directories |
| `--host DEST` | Also read this remote machine over SSH (clears user port forwards; prompts interactively in a terminal if SSH needs a passphrase, password or new host key) and merge at session level. Repeatable |
| `--list-hosts` | List computers on your Tailscale network as `--host` suggestions using matching `~/.ssh/config` aliases (via local `ssh -G`) or `you@host`, without connecting |
| `--export FILE\|-` | Write a private session export (schema 1, mode `0600`) for merging across your own machines |
| `--export-salt HEX32` | Shared 32-hex salt when manually exporting and importing files across machines (`--host` coordinates this automatically) |
| `--import FILE` | Merge a session export file into this scan. Repeatable; needs matching `--export-salt` when combining with a local scan or other exports |
| `--serve[=loopback\|tailnet]` | Serve `story.html` over HTTP with a fresh `?t=<token>` URL |
| `--serve-timeout SECS` | Seconds to keep serving with no terminal (default 300) |
| `--here` | Play it in this terminal instead of a browser tab |
| `--link` | Make a link once the files are ready |
| `--yes` | With `--link`, upload the exact same link payload without asking (works without a terminal too) |
| `--delete <link> <code>` | Delete a link using the code printed when you made it. An ID also works in place of the link |
| `--no-open`, `--open` | Write the story without opening the browser, or open a browser even with `--json` |
| `--json` | Emit one `wywa.result/2` JSON document on stdout; never asks and never opens a browser unless `--open` is passed |
| `--no-color`, `NO_COLOR` | Plain text without ANSI colours |
| `--out-dir DIR` | Where the files go |
| `--recap FILE` | Play a recap file instead of reading your history |
| `--numbers` | Also print the numbers in non-TTY / `--json` output |
| `--agent claude\|codex\|off` | Use your signed-in agent for agent notes, or turn them off |
| `--pi-route direct\|family\|off` | Where agent notes may send Pi sessions; `direct` (the default) sends none today |
| `--no-download` | Linux: don't ask to download Cisco's OpenH264, so no clip unless a checked copy is already in the cache |
| `--yes-download` | Linux: download Cisco's OpenH264 without asking (works without a terminal too) |
| `--openh264 off`, `on`, `status`, `remove` | Linux: turn Cisco's OpenH264 off or back on, see which it is, or turn it off and delete the downloaded copy ([below](#turning-it-off-and-on)) |
| `--verbose` | Also print raw SSH errors and the renderer's own reason when there is no clip |
| `--help`, `--help all` | Short help, or every option and the exit codes |

### Exit codes

| Code | Meaning |
|---|---|
| `0` | Story made. Skipped machines and a missing clip are warnings |
| `1` | Failed |
| `2` | Bad flags or arguments |
| `3` | No coding-agent history in the period |
| `4` | Another `wywa` run holds the output folder |
| `130` / `143` / `129` | Stopped by Ctrl-C / `SIGTERM` / `SIGHUP` |

## The files

They go to `~/Downloads/while-you-were-away-2026/`, or to `~/while-you-were-away-2026/` when there is no Downloads folder. On Linux, your XDG download folder is used. On Windows, `~` is your profile folder, `%USERPROFILE%`.

| File | |
|---|---|
| `story.html` | The story. Open it again any time |
| `recap.json` | The numbers the story is drawn from. It names your project folders, so it is for you, not for sharing |
| `while-you-were-away-2026.mp4` | 4:5 feed clip at 1080 × 1350 and 60 fps |
| `while-you-were-away-2026-vertical.mp4` | 9:16 clip for X at 1008 × 1792 and 30 fps |
| `while-you-were-away-2026-wide.png` | 1200 × 675, for X, Bluesky and LinkedIn |
| `while-you-were-away-2026-story.png` | 1080 × 1920 |
| `while-you-were-away-2026-feed.png` | 1080 × 1350 |
| `while-you-were-away-2026-then-and-now-wide.png`, `-story.png`, `-feed.png` | How your year changed: your first month against your last, at the same three sizes (labelled "tools with complete records only" when a tool's early records expired). Only when the story shows that part, and never uploaded with a link |

Both clips run for 14 seconds with the same score. Each is at most 19 MB.

## What it reads

Folders are found, not assumed: `CLAUDE_CONFIG_DIR`, `~/.claude` and every `~/.claude-*` that holds `projects/` or `history.jsonl`; `CODEX_HOME`, `~/.codex` and every `~/.codex-*` that holds `sessions/` (plus `archived_sessions/`); and T3 Code's own database, read-only, in `userdata/` under `T3CODE_HOME` when that holds one, as T3 Code keeps it, or else under `~/.t3`. On Windows `~` is your profile folder (`%USERPROFILE%`), where Claude Code, Codex and T3 Code keep them: `%USERPROFILE%\.claude`, `%USERPROFILE%\.codex` and `%USERPROFILE%\.t3\userdata\statev2.sqlite`. An agent you run inside WSL keeps its history in that Linux system's home; run `npx wywa` inside WSL to read it.

Pi reads `~/.pi/agent/sessions` by default. `PI_CODING_AGENT_DIR` moves the agent folder. The scan also reads the folder named by `--session-dir`, `PI_CODING_AGENT_SESSION_DIR` or `sessionDir` in the agent folder's `settings.json`, in that order, along with archive folders (`sessions-archive-*`) and extension subagent folders under `state/<extension>/subagents/`. Each `--pi-dir` adds the sessions in the folder you name. When `PI_CODING_AGENT_DIR` is not set, Oh My Pi is also read from `~/.omp/agent` (`sessions/`, archive folders and extension subagents).

Cursor, Gemini CLI, OpenCode and Antigravity are also read automatically, read-only:

- **Cursor:** `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb` (macOS), `~/.config/Cursor/User/globalStorage/state.vscdb` (Linux), or `%APPDATA%\Cursor\User\globalStorage\state.vscdb` (Windows).
- **Gemini CLI:** `~/.gemini/tmp/*/chats/session-*.json`.
- **OpenCode:** `$XDG_DATA_HOME/opencode/opencode.db` or `~/.local/share/opencode/opencode.db`.
- **Antigravity:** `~/.gemini/antigravity-acp`, `~/.gemini/antigravity-cli`, `~/.gemini/antigravity`, and `~/.t3/userdata/providers/antigravity` (or under `T3CODE_HOME`).

For git checkouts referenced by those sessions, `wywa` also reads `.git/config` (and `commondir` or submodule config for worktrees and submodules) read-only so two clones or worktrees of one repository share one project and file identity. Remote URLs are read locally and never exported or uploaded (exports carry only salted hashes).

## Agent notes

Fixed rules count your prompts and keep none of their text. Agent notes are off until you say yes. On your first run in a terminal with Claude Code or Codex signed in, `wywa` asks up front while it scans. Press `v` to see what it would send. It remembers your answer and skips the question when an agent runs it.

> With agent notes on, your own Claude Code or Codex reads a summary of your numbers and a sample of your messages. Each message and session dossier goes only to the service your agent is set up to use now, and never to a proxy or a service you haven't set up. Where wywa can't verify that service, it sends your agent no messages and no dossier.

Your agent writes notes for the story from the summary and from its own session dossier: the stretches it worked while you were away, its busiest moments, the times you stopped it with what you typed just before and after, your projects with it, and how your early and late prompts open. Each agent is sent only sessions recorded under the home its own call uses, never another home's, such as a proxy profile's. You can choose to include project names, stacks, tool use and shipping counts. Each name goes only to an agent that worked on that project. The agent reviews a sample of about 600 messages to check who wrote them and estimate how often you corrected an agent. It uses the preceding reply as context when judging corrections. The story starts while this work runs, and the clips, cards and link omit the agent's notes.

The terminal's summary then gives agent notes one line, such as `Agent notes  on with Claude Code: notes and ranges written`, once your agent is done, or `off`. A run that never offered agent notes has no such line.

Press `a` in the terminal to change the setting, use `--agent claude` or `--agent codex` to choose the agent, or run `npx wywa --agent off` to turn them off.

## A whole year next time

Claude Code deletes session transcripts after 30 days by default, while it keeps your prompt history much longer. So your prompts can cover the year while your agents' work covers only the last month. When that happens, `wywa` says so in one line. To keep a full year, set this in `~/.claude/settings.json`:

```json
{ "cleanupPeriodDays": 365 }
```

## Remote viewing, Tailscale and several machines

When no browser can open on this machine (over SSH, Linux without a display, a container, or Codespaces), `wywa` starts a temporary HTTP server bound to `127.0.0.1` with a fresh unguessable `?t=<token>` query parameter (any request without the exact token gets an empty 404). It prints `http://127.0.0.1:PORT/?t=...` (binding IPv4 loopback directly so `[::1]:PORT` cannot intercept it; Codespaces and VS Code Remote forward it automatically), and over plain SSH prints the `ssh -N -L PORT:127.0.0.1:PORT` tunnel command with `(or the name you SSH here with)`. In a terminal (when color is enabled), URLs and share links are printed as OSC 8 clickable hyperlinks (local file paths emit OSC 8 links locally and plain text over SSH), and `o` opens the story locally or sends the served URL (or story path via `o copy path` when not serving) to your terminal's clipboard via OSC 52 over SSH. Over SSH in a terminal that answers the Kitty graphics or iTerm2 image query, `wywa` still serves the story by default and also offers a one-key prompt (`p`) to play the clip in the terminal instead, the same as `--here`; if the terminal cannot draw images, no prompt is shown, and without a TTY nothing changes. It stops when you press `q` (or after `--serve-timeout` seconds without a terminal, or immediately when an attached SSH session or stdout/stderr pipe disconnects) and never binds `0.0.0.0`. Stale same-host locks from a dead PID are reclaimed automatically with a one-line notice; while a live `wywa` holds the output folder lock, a second run reports its PID, start time, serve stop time and how to stop it instead of suggesting lock deletion.

When Tailscale is running, press `t` in the terminal (or pass `--serve=tailnet`) to bind only to your tailnet IP and print your MagicDNS or `100.x` URL. `wywa` reads `tailscale status --json` read-only and never runs `tailscale serve` or `tailscale funnel`.

Pass `--host DEST` (repeatable; accepts `user@host`, an SSH config alias, IPv4, bare IPv6 such as `fe80::1` or `fd7a:...`, and `ssh://user@[v6]:port`) to merge work from other machines over SSH (`ssh -C`). Multi-machine summaries report the real wall time alongside each side's own duration (this machine and the other machines). On each named destination, `wywa` runs `wywa --export -` (wrapped in `sh -c` for csh/fish login shells) with `-o ClearAllForwardings=yes`, `-o RemoteCommand=none`, `-o RequestTTY=no` and `-o ForwardX11=no` so SSH config port forwards or remote commands are never inherited; before falling back to `npx -y wywa@<version>`, it reuses an exact-version `wywa` already installed on `$PATH` or in the remote user's own `$HOME` npx cache (verified inside `$HOME`, owned by that user, with matching `package.json` version and executable platform binary). Hosts are fetched in parallel in `BatchMode=yes` while your local scan runs concurrently (`wrapped scan --imports-stdin`); when stdin and stdout are a TTY, any host that fails with an authentication or unknown host-key error is retried once in the foreground without `BatchMode`, one host at a time, so SSH can prompt for a key passphrase, password or new host key (Ctrl-C exits 130, stops both SSH and background scan children, and restores the terminal). Without a TTY (agents, CI), `wywa` never prompts. Each skipped host prints a short fix hint (for example the SSH user tried from `ssh -G`, trusting an unknown host key, warning without bypassing when a host key changed, checking an unresolved name, or installing Node 18+). Each `--host` export runs with your exact local epoch window (`--from-ms`/`--to-ms` with `--exact-window`, computed via `wrapped bounds` from system zoneinfo in `--tz` when set, so the remote needs no timezone database and omits clipping-only fields such as `responseUpdates`, `fileEdits`, `stackTs`, `spawnTs`, `commitTs`, `prTs`, `testTs` and per-message `msgs[].first`, while manual `--export FILE` keeps the full clippable format) and a fresh per-run salt, streaming back a versioned JSON export (`schema/export.ts`) containing only keyed hashes, timestamps, project labels and counts—no message text, prompts, file paths or tool arguments. Each fetched host export is strictly validated once inside `wrapped scan --imports-stdin` as it arrives, so one incompatible or unreachable host is reported and skipped while the remaining hosts still merge (and if every host fails, the local scan finishes without re-scanning). Keep any export file written with `--export FILE` private like `recap.json`: it is written `0600` and still holds your project labels and activity records, so it is for merging across your own machines, not for sharing. For the manual `--export FILE` / `--import FILE` flow across machines, pass the same 32-hex `--export-salt` (e.g. `openssl rand -hex 16`) to each export and to the merging scan; mismatched salts exit with code 2 instead of double-counting. Only when exporting or importing does `wywa` create `$XDG_CONFIG_HOME/wywo/machine-id` (or `~/.config/wywo/machine-id`, mode `0600`) with a random hex ID (never a hostname) so same-machine imports don't inflate the machine count; plain scans never write it. Projects and edited files in git checkouts key by their git remote identity (read from session metadata or `.git/config` on disk), so clones of the same repository merge across machines (and two clones of one repository on one machine merge cleanly too); non-git folders key relative to `~` so the same path under `/Users/...` and `/home/...` merges while a non-git folder in a different location under home stays split. Plain Linux scans and pure-Linux merges preserve letter case and Unicode normalization so distinct files such as `Foo.ts` and `foo.ts` never collapse on Linux; when a merge includes any case-folding OS (macOS or Windows), file, `dir:`, and `runtime:` keys NFC-normalise and fold full Unicode case across the merged recap so mixed-case or composed/decomposed paths such as `README.md` or `Café.md` deduplicate cleanly across macOS/Windows and Linux (non-forge self-hosted git remotes still preserve their case). Recognised public model IDs export by name; unlisted or private models export as `{family, version?, salted id}` so counts and `timeline.generations` stay exact under generic labels (`Claude (unlisted)`, `GPT 5.6 (unlisted)`, `a local model`) while a plain local scan with no imports leaves model IDs untouched. A private alias that is one ordinary word in a vendor's codename slot (such as `gpt-4o-acme`) looks like a public codename and exports by name. Cases that still stay separate: checkouts with different `origin` remotes (such as a fork on one machine and upstream on another), remotes with non-default ports (`ssh://host:2222/...` vs `https://host/...`), relative local remotes across machines (`../origin.git`), git `url.<base>.insteadOf` rewrites or SSH config host alias remotes, a deleted checkout on one side with no recorded remote URL, and a deleted `~/.t3/worktrees/<repo>/<task>` worktree with no T3 database record. When a wider export is clipped to a narrower scan window on import, `coverage.truncatedRecords`, `coverage.partial` from oversized records, and `engine.homesFound` reflect the exported period. The engine merges sessions across machines so duplicated sessions count once, parallel agents across machines count as parallel, and prompts on any machine count as presence, while authorship sender and message-tool matching stays within each machine and each machine's T3 database counts as its own home. For tools with partial session history, merged per-tool coverage dates start where every machine with partial records has them ("on all machines since …"). `--list-hosts` matches Tailscale peers against non-wildcard `Host` aliases in `~/.ssh/config` (and `Include`d files) via local `ssh -G` within a short time budget, suggesting `--host <alias>` where a match exists and `--host USER@<name>` with a username note otherwise, without ever connecting to any host. Agent notes read only this machine's history, and multi-machine stories mark sampled corrections, sampled voices, and Detail View agent patterns as "on this machine".

## In the terminal

`--here` plays the clip in the terminal as pixels, over the Kitty graphics protocol or iTerm2's inline images: Ghostty, Kitty, WezTerm and iTerm2 draw it. When the terminal cannot draw images, `--here` opens the story in a browser or serves it locally when no browser is available. Windows Terminal and the Windows console draw neither, so on Windows `--here` opens the story in your browser.

Press `q` during playback to go to the share menu while the command makes your files. Ctrl-C stops the command, including playback, any local story server, the score and any share render in progress. It restores the terminal and exits with status 130. Run `npx wywa` again to make your share files.

## When an agent runs it

When stdout is not a terminal, as when you ask Claude Code or Codex to run `npx wywa`, it asks no questions, writes terse progress lines to stderr (suppressed by `WYWA_NO_PROGRESS=1`), and prints a plain-text relay summary on stdout with absolute file paths and a "For the person you are helping:" block. Your numbers stay out of stdout unless `--numbers` is passed. Pass `--json` for one `wywa.result/2` JSON document on stdout (covering main runs, `--list-hosts`, `--openh264`, `--export FILE`, `--delete`, failures and signals; `--help` and `--version` stay plain text); `--json` never opens a browser unless `--open` is also passed and skips terminal image probing. With `--serve`, it prints the live one-time link and stops when the timeout expires or when an attached SSH session or pipe disconnects. On Linux it downloads nothing without `--yes-download` (which prints Cisco's notice and verifies SHA-256 without prompting); otherwise a missing clip is reported as a warning with exit code `0`, and `--link --yes` names `npx wywa --yes-download --link --yes`.

## The clip on Linux: Cisco's OpenH264

The clip is H.264, and H.264 is patented. `wywa` never ships an H.264 encoder it built itself. On macOS it uses Apple's encoder. Linux has none, so it uses Cisco's OpenH264, whose patent licence Cisco pays, but only for Cisco's own binary, downloaded straight from Cisco to your machine.

The first time `wywa` makes a clip on Linux in a terminal, it asks up front (one keypress; Enter means no; times out to no after 60 seconds):

```
  while you were away

  One question before your story (Linux only, asked once):

  Linux has no video encoder wywa is allowed to ship. Cisco gives one away:
  OpenH264, 0.6 MB from ciscobinary.openh264.org, checked before use and kept
  in ~/.cache/wywo/openh264. Without it you still get the story and the cards,
  just no clip.

    y  download it
    n  not this time
    o  never ask again (npx wywa --openh264 on brings it back)

  OpenH264 Video Codec provided by Cisco Systems, Inc.

  Choose y, n or o. Enter means no.
```

- **Yes (`y`):** it fetches `libopenh264-2.7.0-linux-arm64.8.so.bz2` (or `linux64` on x64) from `https://ciscobinary.openh264.org/`, decompresses it, and keeps it only if its SHA-256 is the one built into `wywo-render` (`wywo-render openh264` prints the file, hash, address and size). The connection is not trusted; the hash is. It goes to `$XDG_CACHE_HOME/wywo/openh264/`, or `~/.cache/wywo/openh264/`, with Cisco's licence beside it as `BINARY_LICENSE.txt`, and later runs use it without asking.
- **No (`n` or Enter):** nothing is downloaded, and you get the story and the cards. It asks again next run.
- **Never ask again (`o`):** saves `"openh264": "off"` to `~/.config/wywo/settings.json` (the same as `npx wywa --openh264 off`) so later runs do not ask; `npx wywa --openh264 on` brings it back.
- **It downloads nothing** when output is not a terminal (unless `--yes-download` is passed, which prints Cisco's notice and verifies SHA-256 without prompting), when the machine has no network address beyond loopback, after a no, or with `--no-download`. **It keeps nothing** when the download fails or does not match the hash, and says so in one line. A file in the cache whose hash does not match is deleted, with one line saying so, and nothing is downloaded that run. In each case the story and the cards are made, and one line says why there is no clip and names the exact command to fix it (such as `npx wywa --yes-download --link --yes`).
- **What Cisco sees:** the download request from your IP address. Nothing from your history is sent.

The sound in the Linux clip is MP3, whose patents have expired; there is no licensed AAC encoder on Linux.

### Turning it off and on

Cisco's licence asks that you can turn its binary off and back on. `wywa` keeps the choice in `$XDG_CONFIG_HOME/wywo/settings.json`, or `~/.config/wywo/settings.json`, written beside the file and renamed over it:

| Command | |
|---|---|
| `npx wywa --openh264 off` | Off: `wywa` never loads the downloaded copy and never asks to download it, even with `--yes-download`, so there is no clip. The copy stays in the cache |
| `npx wywa --openh264 on` | On again: the copy in the cache makes the clip, or `wywa` asks before downloading it |
| `npx wywa --openh264 status` | Whether it is on and where that is saved, and whether the cache holds Cisco's copy, checked against its SHA-256. It changes nothing |
| `npx wywa --openh264 remove` | Off, and the downloaded copy and its licence deleted |

Each prints what it did and how to undo it, ending with `OpenH264 Video Codec provided by Cisco Systems, Inc.`; then it exits without reading your history. While it is off, a run says so in one line, as `Clip   Cisco's OpenH264 is off. Turn it on with npx wywa --openh264 on.` in a terminal and `wywa: no clip: Cisco's OpenH264 is off. …` on stderr otherwise. A settings file that cannot be read counts as off, and that line names the file. On macOS and Windows the switch says in one line that Cisco's OpenH264 is used only on Linux.

Cisco's licence for the binary, reproduced in full as condition 4 requires (also in this package as `OPENH264-LICENSE.txt`):

<details>
<summary>About The Cisco-Provided Binary of OpenH264 Video Codec</summary>

```
-------------------------------------------------------
About The Cisco-Provided Binary of OpenH264 Video Codec
-------------------------------------------------------

Cisco provides this program under the terms of the BSD license.  

Additionally, this binary is licensed under Cisco’s AVC/H.264 Patent Portfolio License from MPEG LA, at no cost to you, provided that the requirements and conditions shown below in the AVC/H.264 Patent Portfolio sections are met.  

As with all AVC/H.264 codecs, you may also obtain your own patent license from MPEG LA or from the individual patent owners, or proceed at your own risk.  Your rights from Cisco under the BSD license are not affected by this choice.  

For more information on the OpenH264 binary licensing, please see the OpenH264 FAQ found at http://www.openh264.org/faq.html#binary 

A corresponding source code to this binary program is available under the same BSD terms, which can be found at http://www.openh264.org

-----------
BSD License
-----------

Copyright © 2014 Cisco Systems, Inc.

All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS “AS IS” AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

-----------------------------------------
AVC/H.264 Patent Portfolio License Notice
-----------------------------------------

The binary form of this Software is distributed by Cisco under the AVC/H.264 Patent Portfolio License from MPEG LA, and is subject to the following requirements, which may or may not be applicable to your use of this software: 

THIS PRODUCT IS LICENSED UNDER THE AVC PATENT PORTFOLIO LICENSE FOR THE PERSONAL USE OF A CONSUMER OR OTHER USES IN WHICH IT DOES NOT RECEIVE REMUNERATION TO (i) ENCODE VIDEO IN COMPLIANCE WITH THE AVC STANDARD (“AVC VIDEO”) AND/OR (ii) DECODE AVC VIDEO THAT WAS ENCODED BY A CONSUMER ENGAGED IN A PERSONAL ACTIVITY AND/OR WAS OBTAINED FROM A VIDEO PROVIDER LICENSED TO PROVIDE AVC VIDEO.  NO LICENSE IS GRANTED OR SHALL BE IMPLIED FOR ANY OTHER USE.  ADDITIONAL INFORMATION MAY BE OBTAINED FROM MPEG LA, L.L.C. SEE HTTP://WWW.MPEGLA.COM

Accordingly, please be advised that content providers and broadcasters using AVC/H.264 in their service may be required to obtain a separate use license from MPEG LA, referred to as "(b) sublicenses" in the SUMMARY OF AVC/H.264 LICENSE TERMS from MPEG LA found at http://www.openh264.org/mpegla

---------------------------------------------
AVC/H.264 Patent Portfolio License Conditions
---------------------------------------------

In addition, the Cisco-provided binary of this Software is licensed under Cisco's license from MPEG LA only if the following conditions are met:

1. The Cisco-provided binary is separately downloaded to an end user’s device, and not integrated into or combined with third party software prior to being downloaded to the end user’s device;

2. The end user must have the ability to control (e.g., to enable, disable, or re-enable) the use of the Cisco-provided binary;

3. Third party software, in the location where end users can control the use of the Cisco-provided binary, must display the following text:

       "OpenH264 Video Codec provided by Cisco Systems, Inc."

4.  Any third-party software that makes use of the Cisco-provided binary must reproduce all of the above text, as well as this last condition, in the EULA and/or in another location where licensing information is to be presented to the end user.  
 


                          v1.0
```

</details>

## Sharing links

Posting with a preview card asks first and uploads only the wide card, the 3 numbers in your post, the year and the constellation. Saying no (or pressing Enter) opens the post with no upload and puts the card on your clipboard (or prints its `scp` command over SSH). When approved, the command prints a delete code. If you have a full share link, the post uses it. When uploading is unavailable, `wywa` says so and offers the card to attach yourself.

A full share link is made only after a keypress in a terminal (`l` or `--link`) or an explicit `--link --yes`. It makes a page with your default clip and cards that you can post as a link. Before it uploads, it lists the default clip, the clip's first frame (a small JPEG the link page shows until the clip plays, made from the clip with your project names hidden and removed again once the link is made or refused), the three cards and the numbers printed on them. Without `--yes`, it uploads only after you type `y` in a terminal. With `--link --yes`, it prints the same list and uploads the exact same files and numbers without prompting, including when there is no terminal. Keep the `npx wywa --delete <link> <code>` command it prints. The code appears only once. Once a post shows the link's preview, X, Bluesky and LinkedIn keep their own copy of the wide card.

The command uses `https://whileyouwereaway.dev` to create links and to delete them by ID. Set `WYWO_LINK_ENDPOINT` to use a different host. A full URL passed to `--delete` uses the host in that URL. Set `WYWO_LINK_ENDPOINT=off` to disable card and full share links and hide the `l` key from the terminal menu.

## Measured

On an Apple M6 Mac (macOS 27), Node 26.13.1 and npm 11.19.1, 24 November 2026, on synthetic histories. The machine was shared with other work; load averages are given where they mattered. The tables below record the 0.1.x–0.2.x measurement baselines before the 0.3.0 relay and `--json` output format; the scripts under `scripts/measure/` have since been updated for 0.3.0.

### Enter to the first frame and to the story, cold through `npx`

`scripts/measure/ttff.sh`. Each run empties npm's cache, installs from `cli/dist/local/wywa-0.1.0.tgz` and runs `wywa`, with Chrome standing in for `open`. The first frame is the reading screen while the engine reads, or the story when the read ended before the page loaded. The scan ends when the engine has written `recap.json`; the story should start within 1 s of that. Each run is in a terminal unless it says otherwise. "Chrome started for each run" launches a fresh headless Chrome, its own start-up included, and headless Chrome draws WebGL on the CPU. "Chrome already running" keeps one Chrome open with the measuring script attached, as a person's browser is; "GPU" means it draws in a window.

| History | Browser | Enter to first frame: median, min to max | Within 3 s | Scan end to story: median, min to max | Within 1 s |
|---|---|---|---|---|---|
| Synthetic, 3,000 prompts in 452 files | Chrome started for each run | 1,959 ms, 1,365 to 2,948 | 8 of 8 | 856 ms, 482 to 1,348 | 6 of 8 |
| Synthetic | Chrome already running | 1,114 ms, 872 to 1,980 | 8 of 8 | 159 ms, 85 to 295 | 8 of 8 |
| Synthetic, stdout a pipe (an agent) | Chrome started for each run | 1,316 ms, 1,116 to 2,323 | 6 of 6 | 548 ms, 356 to 1,179 | 5 of 6 |

On the synthetic home the read ends in about 100 ms, before the browser has the page, so the first frame is usually the story itself; with a browser already running, the reading screen shows for a moment and fades into it. Where the story came more than 1 s after the scan, the browser was still starting: the page draws within about 150 ms of starting to load. On a large real history the reading screen holds the tab while the engine reads, and the story follows within a third of a second. A fresh Chrome starting beside a large read is the slow case; a browser that is already open, as a person's usually is, draws the reading screen at once. While the reading page is open the engine runs at a lower priority, so the browser starts first. Load averages were 10 to 35 during these runs; runs at load 87 to 112 were thrown away.

The open tab and the reading screen passed 13 of 13 checks in Chrome (portrait and wide) and WebKit (`bun scripts/reading.ts` in `story/`, 3 December). The handover had no blank frames, and the open tab hid the link hint when the command made a clip with links off.

### The share files

The cards, score and clips start 1.5 seconds after the CLI opens the story. When the files are ready, the CLI updates `story.html` with the default clip's status.

### No network

`scripts/measure/net-block.sh` runs with sharing disabled and without a terminal. Its macOS sandbox profile kills any process on its first network operation.

| | Result |
|---|---|
| Canary: `nc` to a local listener under the profile | killed (exit 137), so the profile works |
| `npx --offline` from the tarball, `--no-open`: install, scan, page, three cards, score, clip | exit 0, all six files written, nothing killed |
| `npx --offline` from the tarball with the tab: the reading page written and opened through a stand-in for `open`, then turned into the story | exit 0, the page opened, every file written, the page told the clip was made |
| The page in headless Chrome with all IP traffic denied | played to its end (64.0 s); no request off the disk; no page errors |

The sandbox does not log denials, so survival is the evidence. Chrome cannot start under the kill profile, so the page ran under plain denial with its requests logged. Fetching the package from npm is outside the check. Rerun on 24 November after the OpenH264 change, from the rebuilt tarball: 4 of 4, and again after the switch.

On Linux the proof is behavioural, in a container with no network: see [Cisco's OpenH264 on Linux](#ciscos-openh264-on-linux) below. With `--network none`, the default path writes the story and the cards and asks nothing, and with Cisco's library already in the cache it makes the clip too, with nothing on stderr. The Mac these ran on cannot run amd64 containers.

Socket, connect and resolver imports (`scripts/measure/symbols.sh`, `nm` and `objdump`):

| Platform | `wrapped` | `wywo-render` |
|---|---|---|
| darwin-arm64, darwin-x64 | none | none |
| linux-x64, linux-arm64 | none | none (render-native's player no longer spawns `tput`, which brought in `socketpair`, `sendmsg` and `recvmsg`) |

Checked on the binaries in the rebuilt packages on 24 November. Node handles the interactive story's loopback listener, card preview and full share link uploads, link deletion and approved OpenH264 downloads. On Linux, `wywo-render` reads Cisco's file from the cache and checks its hash again.

### Without a terminal

`scripts/measure/non-tty.sh`, stdin empty and stdout a pipe: exit 0 in 9 to 23 s on 24 November (17 s before), the tab opened, five lines on stdout and each one the path of a file that exists, nothing on stderr; `--numbers` adds the count and the post; `--link` exits 1 and uploads nothing. After the switch: 6 of 6, exit 0 in 20 s.

### No clip on this machine

`scripts/measure/no-clip.sh`, with a stand-in renderer that exits 4 for `clip` with a one-line reason and runs the real one for everything else. Without a terminal: exit 0, the story and three cards on stdout and no clip, stderr exactly `wywa: no clip: <reason>`, and `story.html` told there is no clip. In a terminal (`keys.py` with `WYWO_EXPECT_NO_CLIP=1`): the reason printed, the keys reading `c copy card  f show cards  x post on X  b Bluesky  q quit`, `f` showing the cards, `l` saying a link needs the clip, and the other keys as with a clip. Every file of a run is its own: a folder under `$TMPDIR` (or `/tmp`), kept only when a check fails, and the terminal step's output folder inside the home, `out/noclip-<that folder's name>/`, removed at the end; it no longer deletes the home's `while-you-were-away-*` folders, so two runs at once, even on one home, share nothing. Arguments after the home go to `wywa` (the verify skill passes `--only-dirs --claude-dir <home>/.claude`). `WYWO_NOCLIP_CONTROL=1` lets the real renderer make the clip, and its checks fail: the control. 21 of 21 in each of five runs in a row on 24 November, 13 to 15 s each.

One of three earlier runs failed its last check, a renderer still running after `q`. That check ran `pgrep` once over the whole Mac for `wywo-render` or `wrapped scan` followed by the home's path, so another run on the machine could fail it, even one on a home whose path only starts with this one's. With a stand-in renderer for another home running, the old check failed and the new one passed. This run's own renderers had all exited about 2 s before `q`, in a process list taken ten times a second. The check now waits, for up to 10 s, until this run's processes are gone: wywo's process group, which the pseudo-terminal gives it alone, and anything it started that was still alive at `q`. They were gone 35 to 80 ms after wywo exited. A child the run leaves behind on purpose, ignoring SIGHUP and SIGTERM, still fails it, named.

### In a terminal

`scripts/measure/keys.py` in a pseudo-terminal, with stand-ins for `open` and `osascript`: the count, the tab, `c` before and after the cards, the share files and the post, `c`, `f`, `x`, `b` and `q` each doing what the table above says, no "WYWO", only the synthetic home read (452 of 452 files), and none of this run's processes left running (see [No clip on this machine](#no-clip-on-this-machine)). 13 of 13, and again on 24 November after the OpenH264 change, from the rebuilt tarball, and after the switch. With share-link's local stand-in, `l` lists the files and numbers and asks before uploading. On `y`, it prints the link and the delete command with its code. Running that command removed the link and all six entries in the store.

`--here` in a stand-in terminal that answers the Kitty graphics query drew its first frame 893 ms after Enter (from the checkout, the score included). In one that answers nothing, the story opened in the browser instead. Over SSH with a terminal that answers nothing, the files were written and their paths printed. `--here` reads first and opens no reading page.

### Cisco's OpenH264 on Linux

`scripts/measure/openh264.sh`, 24 November 2026, in Docker on an Apple silicon Mac (an arm64 Linux VM that mounts the home folder). Each step is a fresh `node:22-bookworm-slim` arm64 container with python3 added for a pseudo-terminal, installing the published layout offline from `wywa-0.1.0.tgz` and `wywa-linux-arm64-0.1.0.tgz`, on a synthetic home with `--only-dirs`. Its containers, image and network carry the run's name and are removed at the end; the VM's containers, images, networks and volumes were the same afterwards as before. 25 of 25 in each of two runs, after the switch:

| Step | Network | Result |
|---|---|---|
| Stdout a pipe | none | exit 0; the story and three cards on stdout, no clip, nothing in the cache. Stderr, one line: `wywa: no clip: On Linux the clip needs Cisco's OpenH264, which wywa downloads only after you say yes in a terminal. Run npx wywa in one.` |
| The same with `--verbose` | none | a second line: `wywa: the renderer said: wywo-render clip: no H.264 encoder: the clip needs Cisco's OpenH264 2.7.0 library, given with --openh264 PATH` |
| A terminal, with and without `--yes-download` | none | exit 0; no question, one line that the machine is offline, the story and cards, no clip, nothing downloaded |
| A terminal, `y` | an internal network: an address, no way out | the question, then `Could not download it: ciscobinary.openh264.org …`; exit 0, cards, no clip, nothing in the cache |
| A terminal, `y` | the default bridge | the question, with `You can turn it off any time with npx wywa --openh264 off, and back on with --openh264 on.`; the download, the SHA-256 check; the cache holds `libopenh264-2.7.0-linux-arm64.8.so` (`9ac664b0…1ffd82`, Cisco's) and `BINARY_LICENSE.txt`, byte for byte `OPENH264-LICENSE.txt`. The clip: `ffprobe` gives H.264 Constrained Baseline 1080 × 1920 at 60/1 and MP3 at 48 kHz, 14.016 s, 5,648,189 bytes |
| A terminal, again | the default bridge | no question; the clip from the cached copy |
| Stdout a pipe, again | none | the clip from the cached copy; nothing on stderr |
| `--openh264 status` | none | `Cisco's OpenH264 is on (the default).`, the copy checked against Cisco's SHA-256, how to turn it off or delete it, Cisco's text; nothing saved |
| `--openh264 off` | none | `"openh264": "off"` in `~/.config/wywo/settings.json`; the copy kept; how to delete it and turn it back on |
| A terminal, off, with and without `--yes-download` | the default bridge | no question and no clip, with Cisco's copy in the cache and a network; the copy unchanged; one line, `Clip   Cisco's OpenH264 is off. Turn it on with npx wywa --openh264 on.` |
| Stdout a pipe, off | the default bridge | the story, no clip; stderr exactly `wywa: no clip: Cisco's OpenH264 is off. Turn it on with npx wywa --openh264 on.` |
| `--openh264 status`, then `on` | none | `Cisco's OpenH264 is off, saved in ~/.config/wywo/settings.json.`; then `Cisco's OpenH264 is on. wywa makes the clip with the checked copy in ~/.cache/wywo/openh264.` |
| Stdout a pipe, on again | none | the clip from the kept copy; nothing on stderr |
| A terminal, after one byte of the cached library was changed | the default bridge | `The OpenH264 library in ~/.cache/wywo/openh264 was not Cisco's (its SHA-256 did not match), so it was deleted. npx wywa asks to download it again next time.`; no question, the file gone, cards, no clip |
| `--openh264 remove`, with Cisco's copy put back | none | `Cisco's OpenH264 is off, and its downloaded copy in ~/.cache/wywo/openh264 is deleted.`; the folder gone, the setting off |
| A terminal, after remove | the default bridge | no question, the off line, nothing downloaded |
| `--openh264 on`, then a terminal, `n` | none, then the default bridge | `Cisco's OpenH264 is on. wywa asks before downloading it from Cisco the next time it makes a clip.`; then the question again, `Nothing downloaded.`, and `Clip   You said no to Cisco's OpenH264, which the clip needs on Linux. npx wywa asks again next time; npx wywa --openh264 off stops the question.` |

Each of `on`, `off`, `status` and `remove` ends with `OpenH264 Video Codec provided by Cisco Systems, Inc.` The settings file was `0600` in a `0700` folder, with nothing left beside it.

Every step exited 0. Cisco serves both Linux files over HTTPS with a valid certificate: 629,040 bytes for arm64 and 628,667 for x64. The download, the decompression and the check took 0.26 to 0.57 s (three runs). The bzip2 decoder in `lib/bunzip2.js` turns both of Cisco's files into the hashes `wywo-render` holds, in about 0.3 s each. The unit tests hold it to `bzip2`'s own output: several blocks, two streams, long runs and an empty file. They also check that a flipped bit, a cut-off file and a file that is not bzip2 are refused, and that downloads from a local server are kept only on a hash match.

On macOS nothing of this runs: the clip uses VideoToolbox, `wywo-render openh264` does not exist there, and the terminal check's transcript has no mention of Cisco or a download.

### On Windows

On 25 November 2026, `scripts/measure/e2e.mjs` passed 33 of 33 checks in the `windows-e2e` job on GitHub's `windows-latest`, which has no GPU. The job builds the packages there for `x86_64-pc-windows-msvc` with `build.sh` in Git Bash (165 s for `wrapped`, 91 s for `wywo-render`, cold), then `npx --yes --offline` installs the published layout from `wywa-0.1.0.tgz` and `wywa-win32-x64-0.1.0.tgz` through `cmd`, with stdin empty and stdout a pipe, on a synthetic home (the engine's golden fixtures, and T3 Code's database made from `t3.sql`) in a folder whose name has a space.

| Step | Result |
|---|---|
| Default homes: no `HOME`, `USERPROFILE` at the synthetic home, as in PowerShell and cmd | exit 0 in 32 s; 3 homes, 11 files, 14 prompts and 7 sessions, as the engine reads given the folders by hand; the recap, the story, three cards and the clip from Media Foundation; five paths on stdout, nothing on stderr; no folder of the machine in the recap |
| `CLAUDE_CONFIG_DIR` and `CODEX_HOME` at folders outside the profile | the same, in 30 s |
| The story in Chrome, headless and in a window | it starts and plays, every sampled frame lit, with no page error and no request off the disk. The runner draws WebGL through ANGLE's Direct3D 11 on the Microsoft Basic Render Driver, in software, at about 9 frames a second |
| The reading page in Chrome, rewritten every 2 s as the command does, then every 50 ms for 3 s, then the recap written into it | the reading screen draws within 1.6 s, every write lands, and the story takes over the tab 8 to 11 s after the recap |
| With the tab, `--recap` and no `--no-open` | exit 0; `cmd /c start` handed `story.html` to Microsoft Edge |
| `llvm-objdump` on both binaries | neither loads `vcruntime140.dll`, so no Visual C++ Redistributable is needed, nor Media Foundation at start, so an N edition still gets the cards |
| `node --test cli/test/platform.test.mjs` | 4 of 4: the page is written while another program holds it open, once it lets go, or in place while it shares writes as Chrome does |

Before the fixes, in earlier runs and on this Mac: with no `HOME` the engine read no home at all (0 homes, 0 prompts) while the command had found them; both binaries imported `vcruntime140.dll`; and with Chrome loading the reading page every 200 ms, as it does to look for the recap, Windows refused the rename over `story.html` with `EPERM` for more than 2 s, so the recap's write threw and the reading page's rewrites failed until it took the command for stopped.

Not checked on Windows: a terminal (the keys, `--here`, the clipboard and Explorer), Node 18, Windows on Arm and a physical machine with a GPU.

### Node versions

The unit tests (`node --test cli/test/`, 17 of 17) pass on Node 18.20.8 and 26.13.1, and a full run under Node 18.20.8 with stdout a pipe opened the reading page and wrote the story, the three cards and the clip.

### Packages

The platform packages carry the SPEC's names. `wywa-win32-x64` is built on GitHub's `windows-latest` for `x86_64-pc-windows-msvc`, with the C runtime linked in, so it needs no Visual C++ Redistributable, and is checked end to end there (see [On Windows](#on-windows)).

| Package | `npm pack` size |
|---|---|
| `wywa` (measured as `wywo`, before the rename) | 157,035 bytes |
| `wywa-darwin-arm64` | 2,651,224 bytes |
| `wywa-darwin-x64` | 2,894,662 bytes |
| `wywa-linux-arm64` | 2,762,492 bytes |
| `wywa-linux-x64` | 2,943,279 bytes |
| `wywa-win32-x64` | 2,762,160 bytes (25 November, in CI) |
| `dist/local/wywa-0.1.0.tgz`, one file for darwin-arm64 | 2,808,960 bytes |

Built on 24 November with render-native at `2819bb1`. The platform packages are smaller than before because render-native no longer compiles OpenH264 in. None of them holds Cisco's library.

Both layouts install cold and offline: the single file with `npx --yes --package=./wywa-0.1.0.tgz wywa`, and the published layout with `npx --yes --offline --package=./wywa-0.1.0.tgz --package=./wywa-darwin-arm64-0.1.0.tgz wywa`, where npm skips the other platforms' packages.

### Cross builds

`cargo build` for macOS and `cargo zigbuild` (0.24.1, Zig 0.17.1) for Linux against glibc 2.17 and for Windows, Rust 1.93.1, release profile, stripped. Seconds for the first build of each target, dependencies included, at load averages of 45 to 100. That build had render-native as it stood before its v1 commit; v1 then rebuilt on top in 2 to 7 s.

| Target | `wrapped` | `wywo-render` | Ran here |
|---|---|---|---|
| aarch64-apple-darwin | 51 | 66 | yes |
| x86_64-apple-darwin | 79 | 42 | no: no Rosetta on this Mac |
| x86_64-unknown-linux-gnu.2.17 | 160 | 418 | no: no amd64 emulation here |
| aarch64-unknown-linux-gnu.2.17 | 55 | 79 | yes, with no network (see No network) |
| x86_64-pc-windows-gnu | 240 | 87 | no |
| x86_64-pc-windows-msvc, `cargo build` on `windows-latest` (25 November) | 142 | 93 | yes, in CI |

After a source change, each crate rebuilds in 2 to 52 s; the rebuild of the four SPEC targets on 24 November, with `wywo-render openh264`, took 1 to 63 s per crate. The Linux arm64 clip's frames hash differently from the macOS clip of the same recap.

## Building it

From a checkout of this repo:

```sh
sh cli/scripts/build.sh                     # this machine's binaries, the packages, and cli/dist/local/wywa-<v>.tgz
sh cli/scripts/build.sh aarch64-apple-darwin x86_64-apple-darwin \
  x86_64-unknown-linux-gnu.2.17 aarch64-unknown-linux-gnu.2.17
node --test cli/test/
```

Cross builds need `rustup target add` for each target, and `cargo-zigbuild` with Zig for Linux and `x86_64-pc-windows-gnu`. Rust builds go to `~/.cache/agent-wrapped/target-cli`. On Windows, in Git Bash, `HOME="$(cygpath -m "$HOME")" sh cli/scripts/build.sh x86_64-pc-windows-msvc` builds the Windows package with `cargo build`; cargo and node need the `C:/` form of the paths.

The checks, each on a synthetic home under `/tmp`:

```sh
(cd cli/scripts/measure && bun install)
version=$(node -p 'require("./cli/package.json").version')
T=cli/dist/local/wywa-$version.tgz
sh cli/scripts/measure/ttff.sh $PWD/$T -- /tmp/home 12 tty      # Enter to first frame and to the story, cold through npx
WARM=1 HEADED=1 sh cli/scripts/measure/ttff.sh $PWD/$T -- real 3 tty   # the same on your own history, with a browser open: timings only
sh cli/scripts/measure/non-tty.sh $PWD/$T -- /tmp/home           # what an agent sees
sh cli/scripts/measure/net-block.sh $PWD/$T -- /tmp/home         # the default path with the network blocked
sh cli/scripts/measure/symbols.sh cli/vendor/*/*                 # socket symbols in the binaries
python3 cli/scripts/measure/keys.py /tmp/home -- node cli/bin/wywo.js   # the terminal and its keys
sh cli/scripts/measure/no-clip.sh /tmp/home [wywa args]          # a machine whose renderer cannot make the clip
sh cli/scripts/measure/openh264.sh ~/.cache/agent-wrapped/oh264  # Linux arm64 in Docker: Cisco's OpenH264 asked, fetched, checked, reused, switched off and on, removed, refused
node cli/scripts/measure/e2e.mjs --engine cli/vendor/<platform>/wrapped --clip "cli/dist/wywa-$version.tgz" "cli/dist/wywa-<platform>-$version.tgz" -- <work dir>   # npx from the tarballs on a synthetic home, then the story in Chrome (CI's windows-e2e)
node cli/scripts/measure/slow-frames.mjs --cost 200 main=story/dist/index.html   # the page's polls of its own file when each drawn frame holds the main thread 200 ms more, as on a machine drawing in software
```

`bun cli/scripts/measure/gen-history.ts --out /tmp/home/.claude --prompts 3000 --pad 20000` makes a synthetic home: a seeded Claude Code history in four projects.
