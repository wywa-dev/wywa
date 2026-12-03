# while you were out: verification map

The user-facing features of `npx whileyouwereout`, each with the drive that proves it. Launch, doctor and cleanup are in [the skill](../SKILL.md); read it first.

## Baseline

- A run launched with `verify.mjs launch --run <id> --link`, and `verify.mjs doctor --run <id>` passing every check.
- The synthetic home `/tmp/wywo-verify-<id>` holds five homes, named in its marker's `parts`:
  - `claude`: `.claude`, Claude Code sessions from `cli/scripts/measure/gen-history.ts` with 3,000 prompts in four projects. On 24 November that made 353 session files, a recap with 2 sessions at once at the peak, no alone time, and the archetype The Hawk. Every drive reads this one with `--only-dirs --claude-dir <home>/.claude` unless its feature says otherwise.
  - `pi` holds the Pi fixtures, with a Pi extension's subagent folders, from the built revision under `.pi/agent`.
  - `claude-golden`, `codex` and `t3`: the engine's golden fixtures at the built revision, as `.claude-golden` (a second Claude home, holding the sessions T3's records point at), `.codex`, and T3 Code's database at `.t3/userdata/statev2.sqlite`, made from `engine/fixtures/t3.sql` with sqlite3. On 24 November the four together read as 364 files from 4 homes: Claude Code 2 homes and 358 sessions, Codex 2 sessions, T3 Code 2.

  The generator and the fixtures own these numbers; read them from a run's recap, not from here.
- No drive of the same run in progress.

## Driving conventions

- Every drive runs through `verify.mjs exec --run <id> --name <name> --timeout <s> -- node <script> --run <id>`, one at a time.
- Every drive makes its own output folder and its own story page; nothing carries over between drives.
- The app always runs with the synthetic home as `HOME`, `--only-dirs --claude-dir <home>/.claude` and `--out-dir` inside the home.
- Match what the user sees: printed lines, the page's element ids (`#copy`, `#post-x`, `#post-bsky`, `#share`, `#folder`, `#hide`, `#replay`, `#mute`, `#stage`) and `window.story`'s own state, never pixel positions except the stage's thirds for taps.

## What counts as a pass

A check counts only after it has been seen failing.

- Doctor fails against a stopped run and a stale one. Seen on 24 November: the stand-in's group gone (nothing listening, no HTTP answer) and a build at 2819bb1 after `main` moved to 200214d, 10 of 14 passing; in the script tests, a home whose marker names another run, and a run after cleanup. See it fail again after changing doctor.
- Each drive's final checks failed once where their effect was absent, as each feature's proof says. `--before` reruns them that way, through `exec` like any drive, into its own `<drive>-before` capture folder. See them fail again after changing them.
- A drive passes only when it exits 0 with checks run and none failed. Any FAIL line, a skipped sub-feature or a rerun is not a pass. A drive that has failed once and then passed runs twice more in a row, both passing, before it counts.
- A measurement counts only with its sample: frames received, the number of drawn strings audited, the files the engine read.
- Each feature has an unmocked check. Checks that lean on a stand-in say so in their feature file.
- Open each PNG capture before keeping it and check it shows the state its name says, such as the card scene with its buttons, not the first scene.
- The guards refused when they should have: an inherited `CLAUDE_CONFIG_DIR` (exit 3, seen in a developer's own shell), a recap reading 354 files from 2 homes against a home of 353 (exit 3), and a link endpoint unset, `https://whileyouwereout.dev`, `https://example.org` and `http://127.0.0.1:18899` beside the run's 18800 (exit 3 each).

## Reporting proof and skips

- Report each drive's PASS and FAIL lines, its exit code, the run id, the revision and the capture folder.
- Report a check you could not run with the command you ran and the missing prerequisite, such as WebKit not installed. A check reached through another entry point does not cover the one you skipped.
- Report broken app behaviour with the command, what you expected and what happened. Leave product code alone.

## Features

- [The command](command.md): what an agent or a script sees, the tarball through `npx`, and the default path with the network killed.
- [The story page](story.md): the reading screen becoming the story, scenes and controls, hide personal text, and the card scene's share actions. It needs two drives, Chromium and WebKit, and counts only when both pass.
- [The share files](share-files.md): the clip and the three cards.
- [The terminal](terminal.md): the share keys, `--here`, and the clip played as pixels.
- [The optional link](link.md): `l` in the terminal against the run's own stand-in, and the stand-in's home page at a phone size and a desktop size.
- [No clip on this machine](no-clip.md): the story and cards when the renderer cannot make the clip.

## Not mapped yet

- **Enter to first frame within 3 s, cold through `npx`.** A load-bound measurement the cli README owns (`cli/scripts/measure/ttff.sh`), timed in Google Chrome, not Playwright's Chromium; no replay drove it.
- **The Linux clip and Cisco's OpenH264 download after a yes.** Linux only; a Mac cannot run it, and the download is a network exception the owner approved.
- **Real Codex and T3 Code homes, and the light-user and edge recaps.** The synthetic home's Codex and T3 Code homes are the engine's small golden fixtures (2 sessions each), not a generated history at scale. `story/scripts/check.ts` plays the 52 edge recaps as a repository check, contradictions included; the drives play only the synthetic home's recap.
- **The score's sound.** Headless browsers play nothing audible; the story drive checks the sound unlocks on the first tap and mutes, and the share drive checks the clip carries an AAC stream.
- **Real Safari.** `safaridriver --enable` needs admin rights.
- **Rex, Ghostty and iTerm2.** Agents never drive a GUI terminal; a person checks these by hand.
- **The cards' and the clip's numbers.** The link drive checks the page against the post; nothing reads the numbers drawn on `wywo-render`'s PNGs and frames. With no agent records the cards draw "1 agent at a time" (`render-native/src/card.rs`), which the story's card and the link do not say.
