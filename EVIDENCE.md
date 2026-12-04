# Evidence

How to prove a change to "while you were away" works. Agents read this before writing a PR body or a report. A claim needs a capture made this way, from synthetic history only.

Launching and driving every surface is in the verify skill, [`.agents/skills/verify-wywo/`](.agents/skills/verify-wywo/SKILL.md); its [feature map](.agents/skills/verify-wywo/features/README.md) has each feature's checks and how they were seen failing. This file owns the capture rules and the publish path.

## Surfaces

| Surface | Path | Launch | Drive (tier) | Capture |
| --- | --- | --- | --- | --- |
| The command (`npx wywa`, stdout a pipe; the tarball offline) | `cli/` | `vw verify launch --run <id> --link` | harness: `drive-command.mjs` | transcripts in `captures/command/` |
| The story page in a browser | `story/`, written by `cli/` | same | harness: `drive-story.mjs`, Playwright Chromium and WebKit | PNGs of the stage and the clipboard card, `results.json`, in `captures/story-<engine>/` |
| The clip and cards | `render-native/`, run by `cli/` | same | harness: `drive-share.mjs` | `ffprobe.json`, `encoder.txt`, stills and cards in `captures/share/` |
| The terminal: keys, `--here`, the player | `cli/`, `render-native/` | same | harness: `drive-terminal.mjs` with `keys.py` and `pty-term.py` | `keys.txt` and frame stats in `captures/terminal/` |
| The optional link | `share-link/`, run by `cli/` | same, with `--link` (loopback stand-in) | harness: `drive-link.mjs` | `keys.txt` (token masked), `page.html`, `share.json` in `captures/link/` |
| No clip on this machine | `cli/`, with a stand-in renderer | same | harness: `drive-noclip.mjs` (runs `cli/scripts/measure/no-clip.sh`) | `no-clip.txt` in `captures/noclip/` |

Captures live outside the checkout, in `~/.cache/agent-wrapped/verify/runs/<id>/captures/`, and survive the run's cleanup.

## Launch

Follow the skill's Launch section. It builds a committed revision (default `main`) in its own run folder with `cli/scripts/build.sh` and an isolated `HOME`, makes a synthetic home under `/tmp`, and ends with doctor passing. Every script runs through `scripts/vw`, which clears agent home overrides and starts with links off.

## Capture recipes

- **The command:** `drive-command.mjs` keeps each run's command, stdout, stderr and exit code. For a before and after, launch one run at the base commit (`--rev <base>`) and one at HEAD, and keep both transcripts.
- **The story page:** `drive-story.mjs` writes stage PNGs per scene (`scene-<n>-<id>.png`), `reading.png`, `card.png`, `hidden-projects.png` and `clipboard-card.png`. For a before and after, capture the same scene in two runs at the two commits.
- **The share files:** `drive-share.mjs` copies the three cards and pulls stills at 3.0, 6.9, 10.0 and 13.0 s.
- **The terminal:** `drive-terminal.mjs` keeps keys.py's transcript and `pty-term.py`'s JSON stats. A pixel capture of a real terminal is for a person at the screen: agents never screenshot the screen or a GUI terminal, whose other windows may hold private text.
- **The link:** `drive-link.mjs` keeps the transcript with the delete token masked, the page and `share.json`.
- **No clip:** `drive-noclip.mjs` keeps no-clip.sh's transcript.
- **What the scenes say:** `drive-story.mjs` writes every line the scenes draw to `lines.txt` beside the contradiction check's verdict.

Open every PNG before using it and check it shows the state the claim names.

## Publish

Publish only files from a run's `captures/`: attach them to the pull request (drop them into its description or a comment, and GitHub hosts them), in its Evidence section, each with the revision it came from, which each capture folder's `meta.json` names. Attaching is publishing: do it only when your task allows posting. [Public repository](https://github.com/wywa-dev/wywa)

Never publish a capture made from real history, or anything holding a path, project name or prompt from it; the verify skill's guards keep runs on synthetic homes so their captures are safe to share.

## Exemptions

- The Linux and Windows clips: a Mac runs neither; `cli/` and `render-native/` READMEs hold their container and runner checks.
- Rex, Ghostty, iTerm2 and real Safari: a person checks these by hand.

## Per-change checklist

1. Commit the change, then launch a run at that commit (`vw verify launch --run <id> --rev <commit> --link`) and see doctor pass.
2. Drive each feature the change touches with its drive (the story page needs both its Chromium and WebKit drives), and judge it by the feature map's `What counts as a pass`. When the change alters existing behaviour, drive a run at the base commit too.
3. Keep a still for a state, the transcript for the command, and a before and after pair for a change to existing behaviour.
4. Run the skill's cleanup and see its survivor list empty.
5. Publish when allowed, and link each capture with the commit it came from.
