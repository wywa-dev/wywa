# while you were away: build contract

v1, written 2026-11-24. It replaces the prototype contract of 22 November. Launch is Sunday 6 December 2026 (moved from 8 December on 2 December).

## What it is

A person runs `npx wywa`. It reads the session history their coding agents keep on disk and opens a browser tab. The tab plays a short animated story about their year: **what their agents ran while they were away from the keyboard.** While the story plays, the command renders a 12-second clip and three cards for sharing. The recap stays on the machine by default.

**Naming.** The brand is always the full phrase "while you were away", in titles, on screen, on the clip and cards, and in docs. `npx wywa` runs the `wywa` npm package. A global install provides `wywa` and the compatibility alias `wywo`. npm refused `wywo` as a package name on 3 December because it was too close to `yo`.

## Why it is different

`@shadevkumar/agent-wrapped` shipped on 28 October with an animated story about your words: typos, prompts and a letter from your agent. We don't compete there. Our subject is the work that ran without you:

- **Two kinds of light.** Your prompts are few, warm points. Agent work is many cool ones.
- **Trust.** Where you stepped in.
- **The fleet.** Agents at once, and agents started by agents.
- **Two voices.** How much of what your agents read came from other agents.
- **Your constellation.** The ending is a mark drawn from your own data, and it has a name.

No other tool counts corrections, agent-started sessions or concurrency locally. None publishes its scan speed, and none renders a frame-exact clip with a score generated from your data.

## Decided by the owner, 24 and 25 November

| Decision | Choice |
|---|---|
| Name | "while you were away"; command `npx wywa`, package `wywa`, with `wywo` as the compatibility alias after a global install |
| Look | Constellation: every unit of work is a point of light, and scenes rearrange the same points |
| Where it plays | A browser tab, for quality. When no browser can open (SSH, Linux without a display, containers, Codespaces), `wywa` serves the story over HTTP with a fresh `?t=<token>` URL. Over SSH, when `wywa` can confirm the client is on the same Tailscale network, it serves on the tailnet IP straight away (`q` stops it) with a short tunnel fallback; otherwise it binds to loopback (`127.0.0.1`), shows `t` (Tailscale) first when available, prints the `ssh -N -L PORT:127.0.0.1:PORT` tunnel command, and prints the `scp` copy command (preserving non-22 SSH ports with `-P`). Over SSH in a TTY whose terminal answers the graphics query, it also offers `p` to play the clip in the terminal instead, the same as `--here`; if the terminal cannot draw images, no prompt is shown, and without a TTY nothing changes. Multi-machine merges (`--host` or manual `--export`/`--import` with a shared `--export-salt`) store a random hex ID in `~/.config/wywo/machine-id` (mode `0600`, written only when exporting or importing, never on a plain scan) |
| Sharing | Files and a ready post. Posting with a preview card asks once per run before uploading (`y` uploads, `n` or Enter posts without a preview; the story page follows the same rule). A full share link is made only after a keypress in a terminal or an explicit `--link --yes`. Both use Cloudflare Workers and R2 at `whileyouwereaway.dev` |
| History older than 30 days | Prompts cover the whole year. Agent work shows where it is still on disk, and the story says so plainly |
| Sound | A score generated from each person's recap, in the story and in the clip |
| Ending | The constellation with a name: an archetype scored on delegation, trust and the fleet |
| Launch | **Sunday 6 December 2026** (owner, 2 December). Testing is our own: a product-description pass finds the bugs, they are fixed, then the release. No outside tester round |
| Licence | Open source under MIT (25 November). The public repo is a fresh one-commit export of the product folders; the private repo and its history stay private |
| Windows | In v1 if CI proves it (25 November): a full `npx wywa` run on a Windows runner and a `wywa-win32-x64` package. If that run doesn't pass by Monday, Windows is cut from v1 and gets a clear "not supported yet" message. **It passed on 25 November** (`windows-e2e`, 33 of 33), so Windows x64 is in v1 |
| Home page | `whileyouwereaway.dev` with no link sets "The world your agents built / while you were away" over the story's own sky, where the eight archetypes' constellations come forward one at a time and are named, then `npx wywa` with a copy button, the privacy promise under "We don't want your prompts." and the GitHub link (3 December). Until then it played the real story on a synthetic year (25 November) |
| Agent notes | Opt-in (26 November; renamed from "smarter mode" in 0.3.0): the person's own signed-in `claude` or `codex` writes agent notes from a facts pack and sharpens "who wrote what" from a sample of their messages. See **Agent notes (opt-in)** below |
| Pi | In v1 (26 November): Pi coding agent sessions are a source, with the subagent sessions in a Pi extension's subagent folders |
| Shape on a computer | Computer-first (screens session, 25 November): wide windows get a 16:9 stage; phones and the vertical share files keep portrait. The canvas draws at the screen's real pixel density |
| Where development lives | From launch, the one-commit export becomes the working repo for issues, pull requests, releases and npm trusted publishing with provenance. Public CI uses GitHub-hosted runners. The original history stays in the private archive. [Public repository](https://github.com/wywa-dev/wywa) |

Also standing, from earlier rounds and not objected to:

- **Rules first.** Fixed rules make every number. No model reads the person's text unless the person turns on agent notes, and then only their own agent, the service that already received that text.
- **Sources:** Claude Code, Codex, Pi, Oh My Pi, T3 Code, Cursor, Gemini CLI, OpenCode and Antigravity.
- **The stage** is 16:9 in wide windows and portrait 1080 × 1920 on phones and in the vertical share files. Frame-exact `renderAt(ms)` holds at both shapes, and the checks run at both.
- **Cut:** catchphrases, the agent-written letter and second act, and cost or streak as headline numbers.

## Parts

```
schema/        recap.ts v1, the contract between the engine and the story. A change to it is made on its own, with every reader updated.
engine/        Rust. Reads every agent home, writes one recap JSON.
story/         The browser story. Builds to one self-contained HTML file.
look/          constellation.json: palette, glow, point and type sizes shared by story/ and render-native/.
render-native/ Rust. The share clip, the cards and the terminal player, in the same look, with no browser.
score/         TypeScript. A recap and a list of cues in, PCM out. Runs in the page and in Node.
cli/           The `wywa` npm package: finds homes, runs the engine, writes the page, opens it, renders the share files, the ready post, the optional link.
share-link/    The hosted pages and upload endpoint for card posts and full share links.
fixtures/      Synthetic recaps for v1, and their seeded generator.
```

The prototypes that came before v1 are not part of the public repo. Where a checkout still has them, they are references: copy from them; don't build on them in place. `surface/feed-check/stars.ts`, the feed stand-in's star count, is the one prototype file the checks still call.

## The story

A browser page that takes a recap and plays it. It is frame-exact: every frame is a pure function of the recap and a time in milliseconds (`renderAt(ms)`), with all randomness seeded from the recap. Points are drawn in WebGL, and type is rasterised on a CPU canvas.

**Colour.** Warm is the person: their prompts. Cool is the agents: their work. Red is trust: the moments the person stepped in. Model colours are not a story axis in v1. Values are in `look/constellation.json`.

**The point,** decided by the owner on 30 November (lineup rounds 1 and 2): "While you were out, your agents ran as a fleet." The order follows the share files: time without you first, then how many ran at once and agents starting agents, then the constellation. The Two Voices scene is gone; it is now a line in the fleet.

**Scenes,** 55 to 100 seconds in total: each beat holds its words long enough to read, and each scene's last beat its note too (see **Pacing** below). On the synthetic recaps the sample plays 86.2 s, the heavy year (fleet-500, with its year scene) 94.7 s and the owner-shaped fleet 88.5 s; full years play 88.8 to 96.8 s. A light year plays less, and a year with no agent records, which skips the agents' scenes, about 48 to 51 s. Each scene has one sentence it must make true, and the fields it reads:

| # | Scene | The sentence | Reads |
|---|---|---|---|
| 1 | Your sky | "Your agents worked A hours without you." One sky that lands on the hours without you (at 7.3 s on the sample, once each beat before it has held its words). Its last frame says A, "hours your agents worked without you." and, as its support, the agents' hours in all ("Out of 357 hours in all.", left out when it would read as A again). The prompts are said once, on the frame before, and not again. A year with no agent records opens on prompts instead | `totals.prompts`, `rhythm`, `agentWork` |
| 2 | Your clock | When you work and when they work: the two peak hours side by side (the one frame with two numbers, because they are a comparison), then the overnight hours ("34 / hours ran overnight, without you."), with the latest night as its support ("Your latest night: 01:42 on 20 November.") | `rhythm.promptsByWeekdayHour`, `agentWork.aloneByWeekdayHour`, `rhythm.latestNight`, `agentWork.minutesAloneOvernight` |
| 3 | While you were away | The longest run as a comet over the hour grid: "4 h 38 min / the longest one agent kept working without you stepping in." with when and where as its support ("9 November, 21:34 to 02:12, in copper-lantern."). The median run is not shown: it mixes sessions agents and scripts started with yours. The tool and its tool calls are said in Read as text | `agentWork.longestRun` |
| 4 | The fleet | The peak day's real sessions as lanes, and how many ran at once on that day, named by its date ("21 / agents working at once, on 6 November."). The key names the colours only ("you started · agents started"), never "unclear", and is left out when it has one entry. Agent-started sessions are moons orbiting their parent, plus the deepest chain; the moons' hero is the day's sessions started by other agents, past the cap the engine's whole-day count, never the cap. When the peak day has more than the 500 drawn, the note says "500 of the day's 975 sessions shown." Two Voices is the support of the fleet's last beat ("Other agents wrote 12–19% of the instructions your agents got.", or "about 72%" when the range is under 3 points wide): the agent notes' range when they ran, otherwise the rules'. Without it the moons' support is the deepest chain. Read as text says who started the day's sessions, which have no parent on record, and the period's agent hours added up, its subagents and its scripted runs. Every number in one of those sentences is on one basis, the day's sessions or the sessions shown, and says which ("Of the 500 sessions shown, agents started 239: …"); without the engine's whole-day count past the cap, the moons' hero is the sessions shown and its label says so. The totals are named by the recap's period: "this year" within one calendar year, otherwise "since Mar 2025". Scripted runs (batch, cron and eval runs, `startedBy: "script"`) have their own lane colour and key entry, "started by scripts", and are never counted as the person's. Colour is not their only cue: their beads and lane-end stars are smaller, their lanes are dashed, and their key's star is a run of three small ones, so they read in greyscale and to colour-blind eyes, a run of one bead included; when the engine records how many of the peak were scripted, the label says so ("…, 28 of them scripted.") | `fleet`, `agentWork.minutesSummed`, `agentWork.minutes`, `totals.subagentSessions`, `totals.scriptedSessions`, `voices` |
| 5 | How your year changed | "For every hour you were there, your agents worked N.", drawn as N over "agent hours for every hour you were there, in November." with the verdict as its support. When a tool's early records are missing from the months it compares (`YearWindow.expiredSources`), its note says so in one clause ("…; early Claude Code records are missing."). See **How your year changed** below | `timeline`, `sources` |
| 6 | Trust | Every red flicker is you stepping in: "61 / times you stopped an agent mid-turn." with "Each red flicker is one of them." as its support. Interruptions are placed on their days; they come from session records, so they are right in any language. It never claims the rest ran alone, because the person was present for part of the agents' time. With agent notes on and their result ready, the support is the share of the person's messages that were corrections, in red, as a range from the sample ("14–22% of your messages corrected an agent, about 1 in 6."), and the note says "Corrections estimated from 280 of your messages."; Read as text adds what the flickers are, named as interruptions ("Each red flicker is a time you stopped an agent mid-turn."), and which agents read the sample, never the counts again. That range is never placed on days and never shown as an exact count. Without it, Trust shows no correction number, and the note says that corrections need agent notes. It never claims or implies "you never stepped in". See **Corrections** under **Agent notes (opt-in)** | `trust` |
| 7 | What it built | Projects as bodies ("9 / projects you and your agents worked in." with "Warm is your prompts, cool is their time alone." as its support, the planets named and nothing more; each one's hours alone are said in Read as text), then the shipped counters (commits, PRs, test runs and files edited). Only counters above 0 are drawn, and that beat is skipped if fewer than two are | `projects`, `shipping` |
| 8 | Your constellation | The fleet's bodies freeze and join into a mark ("Drawn from your sessions on 6 November, and which agent started which.", the last clause only when the day has a parent link on record), which gets its name and tagline and one line of its evidence ("Most at once: 21."); "Your constellation." leaves as the name lands, and the other evidence is said in Read as text | `fleet.peakDay`, `archetype` |
| 9 | The card | Name, the two biggest numbers, "while you were away" and `npx wywa`, with the share actions | everything SAFE |

**The look, locked 2 December.** The owner grilled every screen and locked a design for each (deck rounds 30 November to 2 December; reference prototypes kept with the grill notes, outside the repo).

- **Pure constellation.** Every structure is drawn as crisp WebGL starlight. No solid vector lines (`stroke`, `strokeRect`, `strokeText`, hairlines, chips), no opaque `fillRect` masks, no CAD brackets or pointer sticks, no fuzzy fog clouds. Text is the only non-star mark.
- **Continuity.** Each scene opens on the previous scene's settled final frame with no jump. Counts animate in step with their stars igniting. Clocks are 24-hour everywhere. Each scene has exactly one bloom peak (`Beat.light`). Reduced motion shows every scene's settled state.
- **Both stages:** 16:9 (1920 × 1080) and 9:16 (1080 × 1920).

| # | Scene | Design | About |
|---|---|---|---|
| 1 | Your sky | **Ignition cascade.** Title, then a warm clockwise fuse as the prompt count climbs (spark), a cool outward launch (eruption), and lights-out on the hours without you, the bloom (alone). The animation runs 1.4, 2.8, 2.5 and 3.2 s as locked; with holds the beats play 1.96, 2.8, 2.5 and 5.76 s on the sample, the last holding the scene's note. Keeps the no-time-alone and no-agent-records branches; records gone are part of the one coverage note | 13.0 s on the sample (9.9 s of animation) |
| 2 | Your clock | **Binary helix.** A standing 3D double helix, 00:00 at the top to 24:00 at the bottom, seven weekday threads; peak hours (3.8 s of animation, 5.18 s with its hold), then the helix tips forward for the overnight hours, the bloom (3.8 s, 6.66 s with the scene's note). The latest night is a pulsing gold star with a 20 px dark clearing | 11.8 s on the sample (7.6 s of animation) |
| 3 | While you were away | **Launch spiral.** The night strand dissolves into one warm prompt star at the eye of a shallow tilted whirlpool; the longest run spirals out (1.6 to 3.4 turns, never crossing), cooling from warm to ice-white with hour and 5-minute jewels, and blooms on landing. Its words arrive as it launches; the end time lands with the head. No median run, no tool-kind legend | 8.0 to 8.4 s |
| 4 | The fleet | **Star armada.** Lanes: a perspective wall of parallel dotted star-streams with a vertical beaded chord at the peak minute, its time on the chord, and the colour key in words. Moons: it folds into a tilted 3D star system; the deepest delegation chain sweeps out as a spiral arm, the bloom, with "N deep" at its tip. Carries the Two Voices line; sessions without parent links are explained in Read as text | 13.4 s on the sample (lanes 5.2 to 8.6, moons 8.2 to 9.8 across the fixtures) |
| 5 | How your year changed | **Crystal colonnade.** A hexagonal crystal tower per qualifying month (a one-hour warm base drum, then glowing icy hour rings) on a dotted floor; the camera swings from a raking angle to square-on at rest. Longest runs reach forward along floor runways; model marks are 4-point sparks with dotted threads. The rule and words are as below | 8.3 to 10.6 s (6.4 to 8.1 s of animation) |
| 6 | Trust | **Crimson rift.** A steep one-point canyon with recent months nearest: a warm prompt ridge, a cool two-bank river, a pale dotted seam where records exist, and deep-crimson bolts striking into beaded stacks for interruptions; a calm gold-and-ice crest when there are none. Copy is `trustCopy` word for word | about 5.9 to 7.5 s, by the data (a guide, not a limit) |
| 7 | What it built | **Ringed worlds, then a step ziggurat.** Projects: the top 5 as tilted ringed planets (a warm dotted globe for prompts, cool terraced rings for time alone), a distant moon band for the rest, and a counting total. Ship (only with agent records and at least two counters above 0): a five-course isometric crystal pyramid (files edited as faces, commits as rims up to a summit jewel, PRs as ice bridges, test runs as mint currents), entering from the ringed worlds. Its note: "Counted from your agents' commands and edits." ("…your agents' commands." when no files were edited), above the coverage. No looping pulse on the final frame | 14.3 s on the sample (projects 4.6 to 7.8, ship 7.7 to 8.8 across the fixtures; 9.2 to 9.95 s of animation) |
| 8 | Your constellation | **Star loom.** A tilted astrolabe plate inside counter-rotating rings; the warm root star lights first, then braided starlight threads weave out hop by hop with 4-point flares (join, 4.0 s). The plate tilts front-on, every vertex locks to the canonical mark, and the name, tagline and one line of evidence land on the bloom (name, 5.6 s). The year ring first appears on the card, as in the locked prototype | 10.4 to 12.9 s |
| 9 | The card | **Blended dial.** The loom's mark glides whole into the card while the plate rim becomes one continuous 60-tick dial with 12 month jewels, the year ring nested inside the ticks. A full sweep sends a light ray from the root star down every thread (1.15 s, with a 40% echo at 4.3 s). Type sits left or below, with a star-beaded divider and the open `( npx wywa )` rail, clear of the share buttons. The link note says what posting uploads and how to make a full share link. The card keeps its words and layout, the same as the native cards and the Copy card | 6.0 s |

**The words on a frame** (copy pass, approved 4 December; the scene note added 6 December). Every frame uses four styles, and a scene's last beat a fifth, centred as one block in the wide stage's left column and on the portrait frame, and no bullets:

- **Hero:** the number, at the scene's size, in its role colour; its baseline sits at 470 on every wide scene, centred on its ink. One per frame. The name is the hero on the constellation's name beat.
- **Label:** 44 px wide and 46 px portrait, ink, up to two lines, directly under the hero. It finishes the hero's sentence.
- **Support:** 32 and 34 px, ink at 0.8, up to two lines, at most one per frame.
- **Note:** 30 px, dim at 0.78, at the frame's foot, at most one: the coverage note, with "shown of" or "estimated from" on the line above. It wraps upward rather than shrink, and a figure's key or labels move up above it however many lines it takes. It keeps clear of the page's pause control (`CONTROL` in `story/src/column.ts`): in portrait it stays centred and wraps narrower or rises above the control, whichever takes less height; on the wide stage a line that would reach the control's corner steps right of it, as before. The startup hint covers the frame's foot for the story's first 5.35 s (`HINT`), so the opening scene holds its note back until the hint has gone, and then holds it as long as its own words.
- **Scene note** (owner, 6 December; this overrides 4 December's "scene notes are never drawn" for these notes only): 30 px, warm at 0.9, at most 64 characters on up to two balanced lines, one per scene, drawn on the scene's last beat and landing with the foot. It stands centred on its column, the axis of the hero, label and support (the frame's centre in portrait, at least 48 px in from each side), a line's height of space above the foot's own lines, or on the foot's line when the foot has none. It never moves sideways: where it would reach the pause control it wraps narrower or rises above it, and on the wide stage, where the column's words leave no room above, it keeps beside the control at down to 28 px instead. Figures make room for it: a key moves up, the ship's counters and the run's when-and-where rise over a tall foot, and the portrait helix stops short of a tall foot so the words under it clear "24:00".

No frame states a number twice. Labels drawn on the figure (hours, months, "you", the fleet's key, project names, "4 deep that day", which the year's deepest chain cannot be mistaken for) stay with the figure. Each scene's note is the agent notes' where it follows the rules' own thread, and the rules' own otherwise; neither states a number its scene shows (`SCENE_STATES` in `share-link/shared/synthesis.mjs`). With Hide personal text, a frame draws only the rules' own note with no project's name. Agent notes change a frame in three more places, each in place of a line: the sampled Two Voices range, the sampled correction range and the agent's tagline. Every line that left a frame is said in Read as text under its scene, after the beat it left, and in the live region with that beat, so nothing true is lost.

**Pacing** (owner, 4 December). A beat holds its words for max(1.0 s, 0.4 s + 0.2 s × the words on the frame), counted from the moment its label and support have arrived, about 1.5 s in, even while its hero is still counting. The words are its hero, label and support; a number is one word, and the foot's note and the labels on the figure are not counted. A scene's last beat holds its note's slot too, counted as 64 characters' worth of words (11, at six characters a word) whatever note it draws, so the note it is given never changes its length. Animation runs at its locked speed: a beat that needs more time plays its animation as before up to the moment its words would fade, holds that frame still for the time it needs, then plays its last moments as they were, so the next beat opens on the same frame. A beat is never shortened. Labels and supports arrive within about 1.5 s of their beat's start, except a line that names what the figure is still drawing (the deepest chain, the year's verdict and the latest night on a quiet day), which lands with it, and the hold counts from there. Agent notes never change a beat's length. The score fits whatever lengths the story gives it; the 14 s clips keep their own storyboard.

**How your year changed.** Decided 30 November by the owner (decisions 26 to 28). One scene, after the fleet and before Trust. Its sentence: "For every hour you were there, your agents worked N." It shows that agents did more of the work as the year went on, not just that the person used them more.

- **The measure.** Divide each month's `agentMinutes` by its `presentMinutes`. On made-up years the ratio stays flat when only use grows (4.1 → 4.1) and climbs when agents take over (2.9 → 18.3). "Hours without you" climbs with use alone.
- **The picture.** One column per month in the story's point style, growing in from the left, on a common scale. A tick on each column marks that month's longest run, labelled only on the first and last month ("1.8 h in May", "14.6 h in Nov").
- **The months.** The chart starts at the first month with at least 5 active days and at least 20 hours present, and runs to the last finished month. The current month is shown only once it is at least 21 days in.
- **Model marks.** A mark on the time axis for each new model generation the person moved to (Claude 5 → 5.5, GPT 6 → 6.1, and so on). At most 6, chosen by sessions. A mark appears only when the records can date that first use: the source that recorded it must have records starting at least 14 days earlier. Marks show timing, never cause.
- **The words.** "Grew" only when the last month shown is at least 1.5× the first, and "eased off" only when the first is at least 1.5× the last. Otherwise "held steady". The comparison uses unrounded ratios. The claim checker holds the words to the numbers.
- **Skipped** when fewer than 3 months qualify.
- **Fields** (engine, `timeline`):
  - `timeline.months[]`: one per calendar month, with an `all` row and a row per source. Presence overlaps across sources, so `all` is not the sum of the source rows. Each row has `agentMinutes` (summed session minutes, subagents included), `presentMinutes` (agent-work minutes inside the presence window), `longestRunMinutes`, `longestRunStartedAt`, `maxParallel` and `activeDays`.
  - `timeline.generations[]`: `{ family, version, label, firstUsed, sessions }`, only for first uses the records can date.

**Notes and the thread** (3 December; rebuilt 6 December). The rules read one thread from each year and tell the story along it, with no model involved (`share-link/shared/synthesis.mjs`).

- **The person's own usual.** Every measure is set against the same person's days, hours and runs: when they prompt against when their agents work alone, a run against the length nine in ten of their runs stay under, the busiest day against a typical one, the first month against the last. Nothing compares a person with anyone else. The engine gives the measures: how each run ended (`agentWork.runs`), the runs that stand out (`agentWork.standoutRuns`), the stretches of 30 minutes or more alone (`agentWork.unattended`), sessions by day, and each month's prompts and projects (`timeline.chapters`, from prompt history too, so they run back past the session records).
- **One thread.** The habit that stands furthest from that usual is the year's thread: the night, long stretches away, a hand on the reins, agents starting agents, one big day, a fleet every day, long runs, quick turns, short hand-offs, staying close, a year that changed, prompts with no records, or none. When more than six in ten of the year's prompts have no session on record, the record itself leads. Staying close is the quietest habit and gives way to any other that is as strong. A thread whose sentence the year would contradict is never picked.
- **What follows from it.** A note of at most 64 characters on each of seven scenes (every scene but the year and the card), no two stating the same fact; the Detail View's portrait of two or three sentences, with the habits behind it.
- **Where it is told.** Each scene's note, the agent's or the rules', is drawn on the scene's last beat (the words on a frame, above), so Read as text and the live narration say it with that beat, reduced motion or not, and the Detail View lists it. A scene's note states no number its scene shows: the rules skip such a line for the next in their list.
- **The Detail View**, "How you worked", is offered from the first frame, with agent notes on or off: the portrait, the habits, each scene's note in story order, and with agent notes the project summaries and the patterns each agent read in its own sessions, under its name. Personal entries go with Hide personal text.
- **Project groups** (7 December). Rows that share a display `group`, sibling agent workspaces of one app, are one project wherever the person is told about projects: the rules' measures (the top project by time alone and by prompts, how many projects), the thread and the Detail View merge them (`projectGroups` in `share-link/shared/synthesis.mjs`, as `mergeProjectGroups` does on the built scene). The facts and every agent request keep one row per key.
- **One share of sessions agents started** (6 December). Every surface gives it one way, as the Dispatcher's evidence counts it: the whole sessions agents started, out of the whole sessions not run by a script, which are neither the person's nor agents'. A day's own count on the fleet, which counts subagents, is said in its own words. Two lines that give the share differently, or differently from the recap, fail the claims check (`share-link/shared/claims.mjs`).
- **More at once is not more alone.** "How your year changed" keeps its measure and its words. Beside it the thread reads two more arcs, first month against last: the most agents at once, and the share of their work without the person. Only the second may be told as agents working more on their own.

**Rules for every scene:**

- **History older than 30 days.** When `coverage.partial` is true, every scene that reads agent work says its range and each tool's later start in one note ("Agent work since 8 Oct, Claude Code's since 23 Oct.", "Time alone since…", "Interruptions since…"), from `coverage.agentWorkFrom` and `sources[].sessionsFrom`; a tool whose records are all gone is named so ("Codex's records are gone"). On multi-machine merges, a tool whose records are partial on one or more machines reports the latest of those partial starts (the date from which every machine has records). Merged recaps add `sources[].machinesWithRecords` (machines with the tool's sessions in the period) and `sources[].machinesWithoutRecords` (machines with its prompts but none of its sessions), as counts with no names. The note says `"on all machines since …"` only when more than one machine has the tool's sessions and none has only its prompts; a machine with prompts but no sessions is named as a count ("Claude Code's since 28 Aug, its records gone on one machine"), and a tool only one machine ran just says "since". Only tools the story can name (Claude Code, Codex, Pi, T3 Code, OpenCode, Antigravity, Cursor and Gemini CLI), and only real dates. With no tool to name, the sky adds "Older agent work is no longer on disk." Prompts still cover the year.
- **Light users.** If `fleet.peakParallel.sessions` is under 2, the fleet becomes "one at a time". With no agent-started sessions there are no moons. If the upper end of Two voices is under 5%, its line in the fleet is left out; when its range is under 3 points wide, it says one rounded share. If there are no interruptions and no correction range, Trust says the person never had to stop an agent, and says nothing about corrections. A recap with one source, one model and ten prompts plays without a broken frame.
- **The 500 cap.** The engine still draws at most 500 sessions for the peak day (`FLEET_MAX`). It now also records that day's true session count, and how many the person and the agents started, beside the 500 drawn (`fleet.peakDay.total`, `fleet.peakDay.startedByPerson`, `fleet.peakDay.startedByAgents`). No line may state the cap as the count, and no line puts a count of the drawn sessions beside a count of the whole day.
- **Project names.**
  - A folder named "name.anything" joins "name" when "name" is a project in the same parent folder. It never overrides a session's own git repository name.
  - A subfolder's work joins the nearest folder above it that is a project, so a monorepo's `packages/web` counts as the monorepo.
  - A folder is a container, and its own sessions go to "other", only when it holds two or more distinct projects and its own sessions are fewer than theirs combined. This is the case for `~/code` (refined 30 November after review).
  - A folder named by a long id goes to "other": a UUID, a ULID, 24 or more hex characters, or a base32-like string of 26 or more characters in one case with a digit-heavy mix. Real names such as "AuthenticationProviderV2" stay.
- **The home page** does not play the story. Its sky is drawn by the story's renderer with the Star Loom's constellations (3 December; `share-link/README.md`).
- **The constellation** is deterministic and different for different people. It is built from the peak day's sessions and their parent links. When there are fewer than 6 bodies, it is built from the busiest days instead. Two recaps with different fleets must never produce the same mark.
- **Hide personal text.** One switch replaces every PERSONAL field with a neutral stand-in. Share files are always made with it on.
- **No contradictions.** Every scene's sentence must hold for the same recap as every other scene's: alone and present time, overnight work and the latest night, records gone and any count of agents. A share file never states a number the recap doesn't have; with no agent records, cards and clip lead with prompts.
- **Reduced motion** is respected.
- **Not a copy.** Spotify Wrapped sets the feeling: big numbers, reveals, an identity at the end. Copy nothing of its look, shapes, type or colours. No brand logos.

**Archetypes.** Names and taglines were approved by the owner on 24 November; The Open Sky on 25 November. Every surface uses them: story, clip, cards and the link page.

| id | Name | Tagline | Scored on |
|---|---|---|---|
| `foreman` | The Conductor | You kept a whole section playing at once. | `fleet.peakParallel` and the median of `maxParallelByDay` on active days |
| `night-shift` | The Night Shift | Your agents did their best work while you slept. | the share of alone minutes that fall overnight |
| `free-rein` | The Long Leash | You set the course, then let them run. | long alone runs with a low interruption rate |
| `hawk` | The Hawk | You let them fly, and stepped in the moment they drifted. | a high interruption rate |
| `delegator` | The Dispatcher | Your agents hired agents of their own. | agent-started sessions as a share of all sessions, and `deepestDelegation` |
| `marathoner` | The Long Haul | Hours-deep runs, start to finish, without you. | `longestRun.minutes` and `medianRunMinutes` |
| `sprinter` | The Pit Crew | Short runs, quick turns, all day long. | many short runs a day |
| `polyglot` | The Diplomat | Every model you met, kept on speaking terms. | several model families and sources in steady use |
| `open-sky` | The Open Sky | Plenty of room left for your agents. | none: given when no other archetype scores at least the floor (0.15), or when there is no agent work on record. Its evidence never claims agent work that isn't there |

**When nothing earns a name** (owner, 25 November): an archetype is earned only at or above the floor. Below it, or with `agentWork.minutes` at 0, the name is The Open Sky. A tie never falls through to list order. Every tagline and evidence line must be true for the recap it ends; the contradiction check reads them.

**Controls.** Tap or click the middle third to pause and resume, the left third to go back a scene, and the right third to go forward. Holding pauses while held, and Space pauses on a keyboard. A small pause/play mark shows the state, and a one-time hint at the start ("Tap the middle to pause · sides to skip · Space on a keyboard") fades after a few seconds.

**The safe area.** On a phone with a notch, rounded corners or a home indicator, the story's frame is fitted inside the device's safe area, and the stage's dark runs on under the insets; the pause mark and the hint sit the same distance in from the safe area's edge. So they keep the same place on the frame whatever the insets, and no word of the story, the coverage note included, is drawn under the home indicator. `make check-story` runs `story/scripts/layout.ts`: for every fixture, with the rules' notes and again with the longest note an agent may write on every scene, at both shapes, at six moments in each beat and every quarter second of the hint, every word stays inside the frame and clear of every other word and the figure's labels and keys, and each scene note stands centred on its column within 3 px and, in portrait, at least 48 px in from the frame's sides; and across phones from 320 × 568 up in both orientations with safe-area insets of 0, 34 and 47 px, 1024 × 600 and a desktop, no word sits under the pause mark as the browser places it, nor, while the hint shows, under the hint.

**Sound.** The score (`score/`) plays with the story from the first tap, because browsers block audio until a gesture. There is a mute control. The score takes the recap and a list of cues, `{ scene: string; startMs: number; endMs: number }[]`, and returns PCM. The story passes its scene timings; render-native's clip passes its own storyboard, through a WAV the command writes.

**Performance.**

- A first frame appears within 3 s of Enter, cold through `npx`, whatever the history's size: a reading screen while the engine scans. The story starts within 1 s of the scan finishing. A large real history takes several seconds to read, and the reading screen makes that wait part of the story rather than a blank tab.
- Playback is 60 fps on an M-series laptop, at 200,000 prompts as well.
- The page is one HTML file with everything inline. Its content security policy blocks script connections. The post buttons can open a loopback tab that the CLI redirects to compose.

**Checks:**

- The determinism script: 20 seeks, twice, with identical pixels.
- The generated edge-case recaps all play clean, including:
  - every light-user case above;
  - partial coverage, and coverage with only two weeks of agent work;
  - zero alone minutes;
  - 500 sessions on the peak day;
  - a peak of 200.
- A playback measure across the whole story.

## The share files

`render-native/` renders these from the recap, with no browser, no ffmpeg and nothing downloaded. All of them are made with personal text hidden.

- **Two clips,** each 12 to 15 s with the same storyboard and cues, H.264 with the score as AAC, asking the encoder for 10 Mbit/s (VideoToolbox's hardware encoder spends 3 to 6 Mbit/s on these mostly dark frames, which is fine), and 19 MB or less each, which keeps them under Discord's free 20 MB. When a file would go over, the encoder tries again at a lower rate. Decided on 27 and 28 November (screens decisions D2 and D3). There is no 16:9 clip in v1.
  - `while-you-were-away-<year>.mp4` is **4:5, 1080 × 1350, 60 fps**. It is the default clip, for Bluesky, LinkedIn, Mastodon and Discord, and the `b` key's compose flow and the terminal's files line point at it. Its four beats have their own 4:5 layout, with the radial figures in the middle and the type above and below.
  - `while-you-were-away-<year>-vertical.mp4` is **9:16, 1008 × 1792, 30 fps**, for X, Stories and Reels. It stays inside X's help-centre caps of 1200 × 1900 and 40 fps, and the `x` key names it. It is the 1080 × 1920 layout scaled by 14/15.
  - **The cut line:** if the 4:5 clip does not pass its checks by Thu 3 December, v1 ships only the vertical clip and the 4:5 clip moves to v1.1.
  - The clips are never encoded by an encoder we compile ourselves; our builds of OpenH264 and `rusty_aac` are removed. Who encodes, by platform:
  - **macOS:** VideoToolbox and AudioToolbox, which Apple licenses.
  - **Windows:** Media Foundation's H.264 and AAC encoders, which Microsoft licenses. It ships once a GitHub Actions Windows runner has made a clip from a synthetic recap. N editions without the Media Feature Pack get the cards and one line naming it.
  - **Linux:** Cisco's own OpenH264 binary, downloaded once after the person says yes, checked against a built-in SHA-256, with Cisco's required notice. The owner approved this second network exception on 24 November. There is no licensed AAC encoder on Linux, so the sound is MP3 in the MP4 if a real upload shows X and Bluesky accept it (MP3's patents have expired); otherwise the Linux clip is silent. With no yes, offline, or when stdout is not a terminal, Linux gets the cards and no clip.
- **The storyboard:**
  1. Your sky with the alone-hours headline.
  2. The fleet: N at once.
  3. Your constellation with its name.
  4. An end card with "while you were away" and `npx wywa` on screen for the last 3 s.
- **Cards:** 1080 × 1920, 1200 × 675 and 1080 × 1350 PNGs. Each carries "while you were away · <year>" (the year from `period.to`) and `npx wywa`. The name and constellation lead all three. Number labels are one line each: "hours without you", "agents at once", "hours your agents worked" (a year with no time alone) and "prompts you sent" (no agent records). The story's own card uses the same words. Both clips' end frames carry the year the same way. Decided 30 November.
- **The then-and-now card** (decided 30 November): the first month shown in "How your year changed" against the last, as three pairs: agent hours for every hour you were there, the longest run, and most agents at once. When a source's early records expired mid-window and the comparison uses only comparable tools, the card labels that scope on the PNG ("tools with complete records only") and the Detail View says so as well. It comes in the same three sizes and is made with personal text hidden. In v1 it is written to the output folder only. It is not uploaded to the share link, and the clips don't change.
- **The sky beat's number** keeps a clear gap inside the warm ring's busiest inner edge on both clips. Numbers are sized to that gap, at most 150 px on the 4:5 clip and 220 px on the vertical clip, so wide numbers like "200,000" get smaller. Decided 30 November.
- **Feed legibility,** for both clips. Every headline number is at least 96 px tall on a 1080-wide frame, or 90 px on the 1008-wide vertical clip. Re-encode each clip at 2 Mbit/s, the vertical one to 720 × 1280 and the 4:5 one to 720 × 900. More than half the stars must survive on every frame compared, and the headline must read at 270 × 480 for the vertical clip and 270 × 338 for the 4:5 one. Use the stand-in, `surface/feed-check/stars.ts` (`story/scripts/feed.ts`, `render-native/scripts/feed-check.sh`). The real-upload check runs before launch, with the owner.
- **One look, two renderers.** Both renderers read `look/constellation.json`. A contact sheet puts render-native frames of both clips next to story frames of the same beats, and the design review signs it off.
- **Repeatable.** Rendering the same recap twice gives the same frame hashes for each clip before encoding, and the same PCM. The MP4's bytes may differ, because the OS encoder owns them.

**The terminal player** (`npx wywa --here`, and when no browser can be opened):

- It plays the clip as pixels over the Kitty graphics protocol or iTerm2 inline images, chosen by asking the terminal.
- It has no text-art fallback. When the terminal can draw nothing, the command prints the file paths.
- It must be seen working, at the block's real size, in Rex, Ghostty and iTerm2.
- On 24 November Rex answered the Kitty query and acknowledged frames at 30 fps. That was in a block the app was not showing, so it sat at 80 × 24.

## Sharing

**By default, nothing is uploaded.** Posting with a preview card asks first and uploads only the wide card, the 3 numbers in your post, the year and the constellation. The terminal asks once per run (`y` uploads, `n` or Enter posts without a preview); the story page follows the terminal's answer, or asks the same question once inline if unanswered. When approved, the command adds the preview link on its own line, prints a delete command, and opens X or Bluesky with the post written. The wide card can show a second number, the year, an activity ring and the start date of partial records. It carries no personal text. Later posts in the same run reuse it, or reuse a full share link if one already exists.

The story opens a tab on the CLI's loopback listener while the terminal is active. The CLI handles the upload and redirects the tab to compose. The story can draw the selected card for the clipboard when the terminal is unavailable. If an upload fails, times out, or is disabled, the terminal opens compose with the original text and offers the card to paste. A non-interactive run cannot upload a card.

Card previews and full share links share the per-address limits and the daily cap of 50,000 creates.

**The ready post,** approved by the owner on 24 November:

> While I was AFK, my agents worked {H} hours without me, {N} at once at their peak.
> My constellation: {name}.
>
> What did yours run while you were away? npx wywa

With no alone time, the first line is "My agents ran {N} at once." With no agent records, it is "{P} prompts to my coding agents."

**The full share link**, made only after a keypress in a terminal (`l` or `npx wywa --link`) or an explicit `npx wywa --link --yes`:

- **Confirmation first.** The command lists exactly what will upload: the three cards, the clip, the clip's first frame as a small still (the link page's poster, so the page paints without fetching the video), and a small SAFE JSON of the numbers the link page shows. In a terminal without `--yes`, it uploads only after a yes keypress. With `--link --yes`, it prints the same file list and numbers and uploads the exact same payload as the interactive link without prompting, including when there is no terminal.
- **What it returns:** a link, plus a deletion token printed once.
- **Link host.** Creation and deletion by ID default to `https://whileyouwereaway.dev`. Set `WYWO_LINK_ENDPOINT` to override the host or set it to `off` to disable both kinds of link. Automated runs use loopback or `off`.
- The upload client sends post previews and full share links. The Linux encoder downloader contacts Cisco after approval. Both kinds of link expire after one year.

## The engine

Command: `wrapped scan [--from DATE] [--to DATE] [--claude-dir DIR]... [--codex-dir DIR]... [--t3-db FILE] [--only-dirs] [--out FILE]`. The default period is the current calendar year up to today.

**Sources:**

- **Claude Code:** session transcripts and their `subagents/`, plus `history.jsonl` from every Claude home. A history entry carries `display`, `project`, `sessionId` and `timestamp`. Never read or keep `display` or `pastedContents` beyond the rules that classify a prompt.
- **Codex:** `sessions/`, `archived_sessions/` and `history.jsonl` (`session_id`, `ts`), from every Codex home.
- **T3 Code:** its own database (`userdata/statev2.sqlite` under `T3CODE_HOME` when that holds one, else `~/.t3/userdata/statev2.sqlite`), read-only. It is used for who started each session and who sent each message. Read it directly, with no intermediate file.
- **Pi:** sessions under `~/.pi/agent/sessions/` and sibling `sessions-archive-*` folders (deduplicated by session ID, or the folder Pi's own settings name), plus the subagent sessions in a Pi extension's subagent folders (`state/<extension>/subagents/`). Pi sessions T3 Code ran are linked to T3's record by file path and counted once. Forked sessions skip the records they copied from their parent.
- **Oh My Pi:** sessions and nested subagents under `~/.omp/agent/sessions/` (and sibling `sessions-archive-*` folders), reported as their own `oh-my-pi` source.
- **Git config (local only):** `.git/config` (and `commondir` / submodule config for worktrees and submodules) inside git checkouts named by sessions, read-only, to derive canonical remote identities for projects and edited files. Remote URLs never leave the machine unhashed.

**Homes are found, not assumed:**

- `CLAUDE_CONFIG_DIR`, `~/.claude`, and every `~/.claude-*` that holds `projects/` or `history.jsonl`;
- `CODEX_HOME`, `~/.codex`, and every `~/.codex-*` that holds `sessions/`.

The flags add more. `--only-dirs` reads nothing else.

**Prompts** come from transcripts and prompt history, each counted once, matched by session id and time. A prompt whose transcript is gone counts in `totals.prompts` and `rhythm`, and in no agent-work field.

**Authorship** is decided in three tiers, recorded per session in `decidedBy`:

1. **App record.** T3's own record wins where it exists.
2. **Structure.** Subagent files, Codex subagent sources, and a message tool call that matches the first message of the session it started. That match also gives `parent`.
3. **Rules.** The machine-message rules: harness templates, status reports, long agent-formatted messages, briefs and loops. Add them to the engine's rules files. A message the rules can't settle is `uncertain`, not a guess.

**Agent work and presence:** see `AgentWork` in the schema. Use `presenceWindowMinutes` = 5. In the README, report how `minutesAlone` moves at 2, 5, 10 and 20.

**Checks, with measured numbers in `engine/README.md`:**

| Check | Pass |
|---|---|
| Golden fixtures, extended with `history.jsonl`, an expired transcript, parent links, T3 records and every new field | match by hand-counted answers |
| Privacy canaries: markers in prompt text, `display`, `pastedContents`, tool output, file contents and assistant text | no marker, no `/Users/` path and no prompt text in the recap |
| Authorship, rules alone (T3 record withheld), scored against T3's record on a real history's T3 sessions | precision of "started by a person" at least 0.85, or the shortfall explained and those sessions marked `unknown` |
| Tokens against `ccusage` on a real history | within 1%, or the difference explained |
| Cold scan of a large real history, every home | 10 s or less |
| Peak memory on that scan | 1 GB or less |

The uncommitted round-two work in `engine/` is the starting point: `authorship.rs` and the message-tool-words rule. It doesn't compile until `mod authorship;` is declared.

## The command

`npx wywa [--from] [--to] [--claude-dir DIR]... [--codex-dir DIR]... [--here] [--link] [--no-open] [--out-dir DIR] [--recap FILE]`

1. Find the homes, run the engine and print a one-line count: prompts, sessions, homes and scan time.
2. Write `story.html` with the recap inline, and open it.
3. After the first frame, render the clip and cards. Starting earlier slowed the first frame in a prototype.
4. Stay in the terminal with the share keys until the person quits.

**Files** go to `~/Downloads/while-you-were-away-<year>/`, or `~/while-you-were-away-<year>/` when there is no Downloads folder.

**Coverage tip.** When coverage is partial, the command prints one line telling the person how to keep a full year next time (Claude Code's `cleanupPeriodDays`).

**When stdout is not a terminal,** as when an agent runs it (`wywa-output-v1` is removed in 0.3.0 with no `--format v1`):
- **Default relay format.** No prompts. Terse progress lines go to stderr (silenced by `WYWA_NO_PROGRESS=1`). Stdout prints a short plain-text relay summary with absolute file paths (`Story`, `Files`, and optionally `Link`, `Facts`, `Hosts`, `Numbers` and `Post`), plus a `For the person you are helping:` block containing exact next steps (tunnel/tailnet/copy commands when serving, or the file path to open) and a truthful privacy line. Your numbers stay out of stdout unless `--numbers` is passed. On Linux, `--yes-download` counts as explicit consent even without a TTY (printing Cisco's notice and download host to stderr and verifying SHA-256, matching `--link --yes`), and every "no clip" diagnostic names the exact command that fixes it (for example `npx wywa --yes-download --link --yes`).
- **Structured JSON (`--json`).** Emits exactly one `wywa.result/2` JSON document on stdout (no ANSI escapes, no cursor restore escape, no image probe, and no `--here` terminal playback even when run in a TTY; progress goes to stderr only). `--json` never asks and never opens a browser unless `--open` is also passed. On success, `ok: true` carries `schema` (`"wywa.result/2"`), `ok`, `version`, `elapsed_ms`, `period` (`{ from, to, tz }`), `story` (`{ path, opened, url, self_contained }`, plus optional serve fields `bind`, `audience`, `stops_after_s`, `stops_at`, `tunnel`), `files` (`{ folder, recap: { path, private }, cards: [{ kind, path }], clips: [{ shape, path }], missing: [{ what, reason, message }] }`, plus optional `facts: { facts, schema }`), `machines` (`{ read: [{ name, sessions? }], skipped: [{ name, kind, message, next? }] }`, where `next` is human-readable advice), `agent_notes` (human-readable status string or `null`), `numbers` (`null` unless `--numbers`), `post` (`null` unless `--numbers`), `warnings` (`[{ code, message }]`), `next` (`[{ say, command? | open? }]`), and optional `link` (`{ url, delete_command }`). On failure (including failed link or share-file renders) or a signal (`SIGINT`/`SIGTERM`/`SIGHUP`), stdout emits one `ok: false` document with `error` (`{ code, message, next }`) and, for signals, `signal` (plus `files: { folder }` when saved), matching the exit code. Subcommands (`--list-hosts`, `--openh264`, `--export FILE`, `--delete`) also emit `wywa.result/2` JSON under `--json` with a `command` field.
- **Exit codes:** `0` story made (skipped machines and a missing clip are warnings); `1` failed; `2` bad flags or arguments; `3` no coding-agent history in the period; `4` another `wywa` run holds the output folder; `130` / `143` / `129` stopped by Ctrl-C / `SIGTERM` / `SIGHUP` (`141` on `EPIPE`).
- **Attached SSH serving.** Attached non-TTY SSH serving stops immediately and releases the output-folder lock if the calling SSH session disappears (`SIGHUP`, `sshd` ancestor exit, or stdout/stderr pipe closed / `EPIPE`, including Linux FIFO `POLLHUP`/`POLLERR`), while detached local or `nohup` serves stay up until `--serve-timeout`.

**Terminal prompts, redraws, links and locks:**
- Every interactive question (OpenH264 download, first-run agent notes, preview-card consent, share-link consent, SSH foreground retry) owns the screen: it suspends and clears the live status line, queues summary lines until answered, and serializes with other prompts while share rendering and serving keep running in the background. Up-front single-key questions accept one key without Enter (Enter takes the default) and auto-default after 60 seconds with a one-line notice.
- Live status redraws are idempotent (skip unchanged draws), clamp visible width strictly under terminal columns at every width so rows never wrap into duplicates, and clear before the closing line on quit.
- In a rich TTY (stdout is a TTY, not CI, `NO_COLOR` unset, `TERM` not `dumb`), `Open` URLs, tailnet URLs, share links and local file paths emit OSC 8 hyperlinks (piped / `NO_COLOR` / `TERM=dumb` output stays plain text, and file paths stay plain text over SSH so clicks never open a client-side file). The `o` key (`o open` locally, `o copy url` over SSH when serving, `o copy path` over SSH without serving) opens the story in a browser locally or sends the URL/path via OSC 52 over SSH.
- Multi-machine summaries report real wall time alongside each side's own duration (`read in X (this machine Y, other machines Z)`), never their sum.
- Same-host output-folder locks whose PID has exited and whose heartbeat is stale are reclaimed automatically with a one-line notice. While a live local `wywa` holds the lock, another run reports the holder's PID, start time, serve stop time (when serving) and how to stop it (`kill <pid>`, `q`, or `--out-dir DIR`), and exits with code 4.

**Remote viewing and multi-machine merge:**
- Loopback serving (`127.0.0.1`, printed as `http://127.0.0.1:PORT/?t=...` so `[::1]:PORT` cannot intercept it) is the default whenever no browser can open; wildcard addresses (`0.0.0.0`, `::`) are refused, and every request without the fresh `?t=<token>` receives an empty 404. Over SSH, when `wywa` can confirm the SSH client is on the same Tailscale network, it serves on the tailnet IP straight away (`q` stops it) and adds a short tunnel fallback for bastion clients; otherwise it shows the ways to watch (`t` for Tailscale first when available, the `ssh -N -L` tunnel with `(or the name you SSH here with)`, and `scp` with `-P <port>` for non-22 SSH ports).
- Tailscale serving (`t` in a terminal or `--serve=tailnet`) binds only to the machine's validated tailnet address (Tailscale's CGNAT IPv4 range or `fd7a:115c:a1e0::/48`) and never invokes `tailscale serve` or `tailscale funnel`.
- `--host DEST` runs `--export -` over SSH (`ssh -C`) on explicitly named destinations only (accepting `user@host`, SSH config aliases, IPv4, bare IPv6, or `ssh://user@[v6]:port`), passing `-o ClearAllForwardings=yes`, `-o RemoteCommand=none`, `-o RequestTTY=no` and `-o ForwardX11=no` so user SSH forwards or interactive remote commands are never inherited. Before falling back to `npx -y wywa@<version>`, the POSIX `sh -c` remote command reuses an exact-version `wywa` on `$PATH` or inside the remote user's own `$HOME` npx cache (verified inside `$HOME`, owned by that user, with matching `package.json` version and executable platform binary). For testing unpublished builds against real hosts, the undocumented `WYWO_HOST_PACKAGE` environment variable overrides the remote package spec passed to `npx -y` (for example a tarball path copied to the host, with leading `~/` expanded to `$HOME/`), bypassing the versioned `PATH`/cache lookup. Hosts run in parallel in `BatchMode=yes` while the local scan runs concurrently via `wrapped scan --imports-stdin`, feeding each fetched host export as it arrives so multi-host wall time tracks `max(local scan, slowest remote)` instead of their sum; in an interactive TTY (never in CI or non-TTY), a host that fails with an auth or unknown host-key error (never timeout, unreachable, changed host key, oversize or bad export) is retried once sequentially in the foreground without `BatchMode` (keeping `-n` so stdin stays isolated from the remote command while SSH prompts via `/dev/tty`, and sanitizing remote stderr control/escape sequences) while the live status line is paused and raw mode is turned off and restored afterwards (Ctrl-C exits 130, stops both SSH and background scan children, and cleans up). Skipped hosts print a classified, sanitized reason plus a concise fix hint (auth denied names the effective `ssh -G` user, unknown host key suggests `ssh <host>`, changed host key warns without suggesting a bypass, unresolved hostname points to `--list-hosts`, and missing remote `node`/`npx` suggests Node 18+). `--list-hosts` matches Tailscale peers against non-wildcard `~/.ssh/config` `Host` aliases via bounded parallel local `ssh -G` (within a ~2 s budget, never connecting), suggesting `--host <alias>` on match and `--host USER@<name>` with an account-name footer otherwise. `--host` computes period bounds via `wrapped bounds` (system zoneinfo) so Node ICU tzdata lag cannot shift day boundaries, requests an exact-window export (`--from-ms`/`--to-ms` with `--exact-window`, omitting clipping-only metadata such as `responseUpdates`, `fileEdits`, `stackTs`, `spawnTs`, `commitTs`, `prTs`, `testTs` and per-message `msgs[].first`, while manual `--export FILE` keeps the full format), validates each fetched export once inside `wrapped scan --imports-stdin` (skipping incompatible hosts resiliently without aborting the merge, and returning a local-only recap with no re-scan if all hosts fail), and merges sessions in the engine so shared sessions count once, concurrent agents across machines count as parallel, and prompts on any machine count as presence. Git repositories (from session metadata or `.git/config` on disk) key projects and edited files by their remote identity so clones merge cleanly across machines and on one machine; non-git folders key relative to `~` (different folders under home still split). Plain Linux scans and pure-Linux merges preserve letter case and Unicode form (`Foo.ts` and `foo.ts` stay distinct on Linux); when a merge includes any case-folding OS (macOS or Windows), file, `dir:`, and `runtime:` keys NFC-normalise and fold full Unicode case across the merged recap using each export's pre-folded keys so mixed-case and composed/decomposed paths such as `README.md` or `Café.md` deduplicate across OSes (non-forge self-hosted git remotes preserve their case). Recognised public model IDs export by name; any private, custom, or unlisted model is exported as `{family, version?, salted id}` so per-model counts and `timeline.generations` stay exact under generic labels (`Claude (unlisted)`, `GPT 5.6 (unlisted)`, `a local model`), while a plain local scan with no imports leaves model IDs untouched. The name rule is a grammar, not a fixed list: a private alias made of one ordinary word in a vendor's codename slot (for example `gpt-4o-acme`) looks like a public codename and exports by name. Exports travel only between your own machines and are private like `recap.json`. Cases that still split: checkouts with different `origin` remotes (such as a fork vs upstream), remotes with non-default ports, relative local remotes across machines, git `url.<base>.insteadOf` rewrites or SSH config host alias remotes, a deleted checkout on one machine with no recorded remote URL, and a deleted `~/.t3/worktrees/<repo>/<task>` worktree with no T3 database record. When a wider export is clipped to a narrower scan window on import, `coverage.truncatedRecords`, `coverage.partial` (from oversized records), and `engine.homesFound` still reflect the exported period. `engine.machines` records the merged machine count; story and cards show `· N machines` with no host names. Authorship sender matching, message-tool call gaps and parent links stay within each session's own machines; a session kept once for identical copies on several machines belongs to all of them, so its children on any of those machines still find it. Only when nothing on its own machines sent a session's first message may an agent on another machine match it: only by a brief's opening, never a short message, and only when the brief was sent at most `start-window-seconds` (10 s) before that first message or up to 1 s after it for clock skew, the same window as the rule for a session opened just after an agent's message tool call. That covers an agent opening a session on another machine over ssh without reaching back to a brief resent elsewhere hours later. Harness templates are recognised across all merged machines on purpose, because a template belongs to the harness, not to the machine: a long opening that reaches `template-sessions` only when every machine's sessions are pooled is a template in the merged recap, even though each machine alone counts it as a person prompt. Each merged machine's T3 database counts as its own home in `engine.homesFound` and `sources[t3].homes`. Agent notes stay local to this machine's history; on multi-machine recaps, sampled corrections, sampled voices, and Detail View agent patterns, scene notes and project summaries carry an "on this machine" scope tag.

**Packaging.** One npm package, `wywa`, with the bins `wywa` and `wywo` at one entry, and per-platform packages `wywa-darwin-arm64`, `wywa-darwin-x64`, `wywa-linux-x64`, `wywa-linux-arm64` and `wywa-win32-x64` holding the engine and render-native. CI's `windows-e2e` runs the whole command from the Windows packages on `windows-latest`; any other platform gets one line and exit 1. The story page is a single inline file. Build it, `npm pack` it, and run it cold from the tarball. **Publish nothing:** claiming the npm name needs the owner.

**Stays local, as a test:**

- The default path runs end to end with uploads off and no terminal inside a sandbox that kills any process on its first network use: `sandbox-exec` (`cli/scripts/measure/net-block.sh`).
- The page plays to its end with an empty network request log before any post button is pressed.
- The macOS binaries import no socket symbols. On Linux, where Rust's standard library brings in `socketpair` for spawning processes, the proof is behavioural: the command runs end to end in a container with no network.
- The interactive CLI can listen on loopback for the story's post buttons. The page itself makes no background requests off the machine.

**The first frame** (the reading screen) comes within 3 s of Enter, cold through `npx`, and the story within 1 s of the scan finishing. The command and the story have READMEs with the measured numbers.

## Rules for every builder

- Read `AGENTS.md`. Its private-data and shared-machine rules are binding.
- **Your folders only.** Each builder owns the folders named in its task and commits only those, with explicit paths.
- **Schema changes** are proposed in your report, never made by you.
- **Synthetic data** for everything in the repo. Runs on a real history print counts and timings only, and write to `~/.cache/agent-wrapped/`.
- **Nothing outward.** No remote, no publish, no deploy, no domain, no account, without the owner.
- **Writing.** No code comments that restate the code. A README says how to run the part and what was measured.

## Done for v1

- `npx wywa` from a local tarball, on a clean macOS account, shows its reading screen within 3 s and a real year within 1 s of the scan finishing.
- Every scene is true for a heavy user's real history, a light user's synthetic history and a Codex-only synthetic history.
- The clip and the cards exist, carry the name and the command, and pass the feed stand-in.
- The score plays in the story and is in the clip.
- `--here` is seen working in Rex.
- The no-network test passes.
- The optional link works against the local stand-in, ready to deploy once the owner picks hosting.
- A design review, by someone who did not build it, signs off frames from every scene and the contact sheet.

## Before launch, with the owner

- A USPTO search for "while you were away" in classes 9 and 42.
- Claim `wywa` and the five platform names (`wywa-darwin-arm64`, `wywa-darwin-x64`, `wywa-linux-x64`, `wywa-linux-arm64`, `wywa-win32-x64`) together, so nobody else can register a platform name that would install on users' machines. Set up npm trusted publishing for `wywa-dev/wywa`.
- Set up `whileyouwereaway.dev` on Cloudflare Workers Paid. The owner handles the domain and DNS. Deployment follows `share-link/README.md`.
- The developer test and the real-upload feed check.

## What earlier rounds found

- **Fast is real.** The engine reads tens of gigabytes of history in seconds, limited by the disk.
- **Authorship is the hard problem.** Session files don't say who wrote a user-role message. Rules alone first called "started by a person" right less than half the time against T3's record.
- **Most Claude Code users have about 30 days of transcripts.**
- **Stories draw to a canvas,** with type rasterised on the CPU. Otherwise frames differ between page loads.
- **In-browser video export is fragile:** fast in Chrome, frame skips in Safari, minutes in Firefox. The native renderer makes the clip in 7 to 8 s.
- **Where it plays.** A scored comparison put the browser tab at 22 and terminal pixels at 21 out of 25. A hosted folder-drop page scored 14 and is out.
- **The posts that spread** carried the person's own image and the command in the text.

## Agent notes (opt-in)

Decided 25–26 November. Three layers:

1. **Rules** count everything, as today, and pick a seeded random sample of about 600 user-role messages (7 December: about 300 until then, which on a real history left the voices range 16 to 17 points wide, so it was never shown).
2. **The person's own agent** (`claude` or `codex`, whichever is signed in) judges only that sample, on what rules can't read. For each sampled message it labels `person`, it also judges whether the message is a correction, reading the agent's message just before it as context (see **Corrections** below). It returns counts and ranges, never text. The sample goes in batches of 150, and a batch whose answer leaves a message out or puts it in two lists is asked again, up to three times in all (7 December: a model drops or repeats one id of 150 often enough that a single answer cost the whole sample); an agent with any batch still unanswered adds nothing to either range. Each message goes only to the agent that originally received it, and only when it was recorded under the home that agent's own call uses (6 December): Claude Code text from `~/.claude` (or `CLAUDE_CONFIG_DIR`) to `claude`, Codex text from `~/.codex` (or `CODEX_HOME`) to `codex`. A session recorded under any other home, a proxy profile's such as `~/.claude-proxy`, T3's or another app's, is never sent, whatever its models say; the recap still counts it.
3. **The person's own agents write notes, in two stages** (3 December; one stage, from a facts pack alone, until then).
   - **Each agent reads its own dossier.** On an opt-in scan of only the homes the agents' own calls use, the engine builds one dossier for each agent, from the sessions that agent already received and nothing else: its longest unattended stretches with the prompt each followed, the days it ran most at once, a spread of the times the person stopped it with what they typed next, its projects, and its early and late thirds of prompts. A stretch or a burst that any other session took part in is left out whole. The agent returns up to four patterns: how the person scopes, steers, corrects and delegates, and what changed. A pattern is shown in the Detail View under that agent's name and passed to no other agent.
   - **One agent writes the film's notes** from the year's facts, the thread the rules found, the rules' own note for each scene, its own patterns and the moments of its own dossier with nothing the person typed (its stretches, busy days, stops, projects and early and late prompting, 6 December). Each scene note ties what the scene shows to a habit, a project or a moment, and never restates a number the scene already shows: a line per scene, a tagline, a portrait for the Detail View and per-project summaries. The facts are numbers by default. With `p`, a project's name, stack, tool mix and shipping go only to an agent that already worked on that project; every other project goes under a neutral label ("project 3") with its numbers only (26 November). Sibling agent workspaces of one app (a display `group`, 7 December) stay one row per project key in every request and dossier: the shared name goes to an agent only for a key it worked in, and a line that names a project beside a "project N"'s numbers is dropped. Of one run or one stretch, an agent is given the details only when its own sessions made it up.
   - **Where the text may go** (owner, 4 to 6 December). Before any request that carries history (sampled messages or a dossier), wywa checks again whether anything would send that agent's text somewhere other than its own service: an endpoint, base-URL, proxy or provider-override setting in the environment, in the agent's settings or config files read as text, in a managed-policy location, in the hosts file, or a system proxy. When one exists, the agent is sent nothing, and the terminal names the agent and the setting (never its value). When the agent chosen to write the notes is withheld or signed out, another agent the person allowed writes them, or the rules' notes stay, and stderr says which. The agent starts with wywa's own allowlisted environment (its home, its login and what any program needs) and its non-persisting flags. A machine whose Claude goes through a local proxy (`ANTHROPIC_BASE_URL`) sends Claude no history.


**What changes at launch.** Agent notes refine who wrote what in Two Voices and estimate how often the person corrected an agent in Trust. Kind of work stays out of the story.

**Corrections.** Decided 29 November by the owner (decisions 21 to 24).

- **What counts.** A correction is the person stepping in because the agent got it wrong: a mistake, something broken, not what they asked, or too far. Changing course after the agent did what was agreed ("that works, but let's try B") is not a correction. The agent's prompt uses these words.
- **Pasted text.** The correction estimate counts pasted text as part of the person's message.
- **What the agent sees.** Each sampled `person` message, with the agent's message just before it in the same session, trimmed to its first 200 and last 450 characters. Each message and its context go only to the agent that originally received them, as for Two Voices. The engine adds the context to the sample rows it already writes.
- **The range.** For messages the agent labels `person`, n is the number of messages, c is the number of corrections and u is the number it is unsure about. Use the lower bound of the 95% Wilson interval at c and the upper bound at c + u. Multiply both bounds by 0.87 and round outwards to whole percent. If n is under 60 or the range exceeds 15 points, Trust behaves as with agent notes off. The result is cached with Two Voices.
- **Where the rules count goes.** The engine still counts rule-found corrections for its own tests, but no scene, facts pack, agent note, archetype or share file reads that count. Share files carry no correction number of any kind, because they carry only what the rules make.

**Pi routing** (owner, 6 December). Pi records a provider's name and a model beside each call, but never the server the call reached, so no Pi record proves that a message reached Anthropic or OpenAI themselves. The route is saved with the rest of the choice, and `--pi-route` sets it:

- `direct` (the default): a Pi session goes to `claude` or `codex` only when its records prove the provider was first-party Anthropic or OpenAI. Pi's never do today, so every Pi session stays on the machine.
- `family`: the person's opt-in to routing by model family. A Pi session goes to `claude` when every call named a `claude-` model, and to `codex` when every call named one Codex's route allows (after any `vendor/` prefix); mixed or unknown families stay local. It applies alike to the message sample and the dossiers.
- `off`: no Pi session is ever sent.

The recap is the same whatever the route.

**Asking.** Once, on the first run, in the terminal while the scan runs, and remembered: `y` turns it on, `p` turns it on with project names too, `n` leaves it off, and `v` shows exactly what would be sent and then asks again. `--agent claude|codex|off` and the `a` key change it; `--agent` keeps what the person already allowed that agent to read. Never asked when an agent runs wywa (the calling agent writes the notes itself) or when no agent is signed in.

**Timing.** The story never waits. The agents start when the scan ends and run in parallel. With no terminal, the command waits up to 90 seconds for them, then writes what it has. Notes that arrive while the film plays reach the Detail View at once and the stage on the next play-through, so no beat on screen changes its note; the sampled ranges reach the beats not yet entered. Results are cached under the recap's identity, the route and who was withheld, so later runs have them from the first frame. The terminal's summary says, in one line in the summary's style and once the agents are done, whether agent notes are on, with which agents, and what the story shows from them, read from the saved notes, ranges and patterns rather than from whether every call succeeded: `Notes    on with Claude Code: notes and ranges written`; a range the story shows is written even when another agent's or the other range's calls failed (`…: notes failed, voices range written`); a range it does not show is too wide to show, not sampled or failed (`…: notes written, ranges too wide to show`); patterns in the Detail View count when the notes failed (`…: notes failed, ranges failed, patterns written`); only with nothing to show does it say `…: failed, so the story uses the local numbers`; or `Notes    off`. While the agents still work after the share files are made, the live line shows `Agent notes writing…` above the static `Next` key menu. A person who quits first is told `…: stopped before the notes and ranges were written`. One turning them off with `a` is told `Agent notes: off.` once, and the summary adds no line. The line is never shown when agent notes were never offered or an agent runs wywa. The `a` key is labelled `agent notes`.

**Grounding** (6 December; tied to the items each line cites after review, 6 December). An agent writes its own line for each scene, the tagline, the portrait, each pattern and each project summary, and returns with each the ids of the facts it rests on, in a strict schema. A line is shown only if every number, date, time and duration in it is, character for character, how the story writes one of those facts (the overnight hours and the 30-minute threshold are always allowed), and every project name in it is one its writer was given (`share-link/shared/check.mjs`). A word for which way something went (grew, fell, held steady) must agree with a cited trend or with the sentence's own two quantities, first then second; a comparison of two cited facts must have them the right way round; a line gives no cause ("because", "made them", "led to", "is why" and the like), as no fact is one; each cited number keeps whose it is, so the person's prompts and stops are never the agents' and the agents' hours are never the person's; a scene note restates no number its scene already shows; a line may repeat no five words in a row of anything the person typed; and the recap may contradict none of its claims (`share-link/shared/claims.mjs`). Each fact sits under the one run, day, stretch or stop it is about, or under the whole year, and says whose sessions it counts. A line tells of one run or day at most. The Out scene shows one run and the fleet one day: a note there about any other names that one's date and never opens on "It", "This" or "That", which would read as the one on screen, and when its writer was not given the run on screen it must be plainly about something else. A dossier counts one agent's sessions alone, so a line drawn from it names that agent ("with Claude") and is never the person's total. A ranking word ("the most", "more than any", "the top", "busiest") needs a fact ranked across every agent's sessions (the year's longest run and stretch, its peak, busiest day and hours, its top projects), never a dossier's. Every share has its whole in a few words, the canonical first ("of the sessions not started by a script", "of their time alone", "of your prompts"; `denominatorOf` in `share-link/shared/check.mjs`), and a line gives a share only with one of them in the same sentence, as the rules' own lines do. Otherwise the rules' own line stays.

**History stays clean.** wywa's own agent calls are never saved as sessions: `claude --no-session-persistence` with `CLAUDE_CODE_SKIP_PROMPT_HISTORY=1`, and `codex exec --ephemeral` with history persistence off. The engine also skips any session that starts with the facts-pack marker.

**Share files** never carry agent lines. They stay exactly as the rules make them.

**Promise (README, terminal):** "With agent notes on, your own Claude Code or Codex reads a summary of your numbers and a sample of your messages. Each message and session dossier goes only to the service your agent is set up to use now, and never to a proxy or a service you haven't set up. Where wywa can't verify that service, it sends your agent no messages and no dossier."

The owner reworded the second and third sentences on 4 December to what wywa can verify: until then they read "Each message goes back only to the service that already received it. Nothing goes to a service you don't already use.", which no record of a past call could establish. The README and the home page quote this text word for word; the terminal's up-front question paraphrases it under owner-approved 0.3.0 wording while `cli/lib/agent/consent.js` keeps the full text. The home page carries it under "We don't want your prompts." as its agent-notes line (6 December; until then it carried a line of its own, which said "a service you don't already use").

## Not in v1

- A hosted folder-drop page.
- Installed agent skills or plugins.
- Any third-party model reading the person's text. Agent notes use only the person's own agent. A relay on Cloudflare Workers AI (zero data retention) comes after it has been measured.
- Kind of work from agent notes. The owner's labelling pass did not validate it.
- Leaderboards or percentiles.
