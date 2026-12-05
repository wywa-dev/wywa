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
| Where it plays | A browser tab, for quality. Terminal pixels are the fallback: `--here`, or when no browser can be opened. Asked from inside an agent, it opens the same tab. Rex is the test terminal |
| Sharing | Files and a ready post. Posting makes a card preview link. A full share link asks first. Both use Cloudflare Workers and R2 at `whileyouwereaway.dev` |
| History older than 30 days | Prompts cover the whole year. Agent work shows where it is still on disk, and the story says so plainly |
| Sound | A score generated from each person's recap, in the story and in the clip |
| Ending | The constellation with a name: an archetype scored on delegation, trust and the fleet |
| Launch | **Sunday 6 December 2026** (owner, 2 December). Testing is our own: a product-description pass finds the bugs, they are fixed, then the release. No outside tester round |
| Licence | Open source under MIT (25 November). The public repo is a fresh one-commit export of the product folders; the private repo and its history stay private |
| Windows | In v1 if CI proves it (25 November): a full `npx wywa` run on a Windows runner and a `wywa-win32-x64` package. If that run doesn't pass by Monday, Windows is cut from v1 and gets a clear "not supported yet" message. **It passed on 25 November** (`windows-e2e`, 33 of 33), so Windows x64 is in v1 |
| Home page | `whileyouwereaway.dev` with no link sets "The world your agents built / while you were away" over the story's own sky, where the eight archetypes' constellations come forward one at a time and are named, then `npx wywa` with a copy button, the privacy promise under "We don't want your prompts." and the GitHub link (3 December). Until then it played the real story on a synthetic year (25 November) |
| Smarter mode | Opt-in (26 November): the person's own signed-in `claude` or `codex` writes agent notes from a facts pack and sharpens "who wrote what" from a sample of their messages. See **The smarter mode** below |
| Pi | In v1 (26 November): Pi coding agent sessions are a source, with the subagent sessions in a Pi extension's subagent folders |
| Shape on a computer | Computer-first (screens session, 25 November): wide windows get a 16:9 stage; phones and the vertical share files keep portrait. The canvas draws at the screen's real pixel density |
| Where development lives | From launch, the one-commit export becomes the working repo for issues, pull requests, releases and npm trusted publishing with provenance. Public CI uses GitHub-hosted runners. The original history stays in the private archive. [Public repository](https://github.com/wywa-dev/wywa) |

Also standing, from earlier rounds and not objected to:

- **Rules first.** Fixed rules make every number. No model reads the person's text unless the person turns on the smarter mode, and then only their own agent, the service that already received that text.
- **Sources:** Claude Code, Codex, T3 Code and Pi.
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

**Scenes,** 55 to 90 seconds in total (the owner's lineup cuts, 30 November, shortened it). Each has one sentence it must make true, and the fields it reads:

| # | Scene | The sentence | Reads |
|---|---|---|---|
| 1 | Your sky | "Your agents worked A hours without you." One sky that lands on the hours without you (at about 6.7 s in the locked ignition cascade). The prompts and total agent hours become small lines, as in the clip's first beat. A year with no agent records opens on prompts instead | `totals.prompts`, `rhythm`, `agentWork` |
| 2 | Your clock | When you work and when they work: a week dial with warm and cool rings, the latest night, and one line for the overnight hours | `rhythm.promptsByWeekdayHour`, `agentWork.aloneByWeekdayHour`, `rhythm.latestNight`, `agentWork.minutesAloneOvernight` |
| 3 | While you were away | The longest run as a comet over the hour grid | `agentWork.longestRun` |
| 4 | The fleet | The peak day's real sessions as lanes, and how many ran at once. Agent-started sessions are moons orbiting their parent, plus the deepest chain. When the peak day has more than the 500 drawn, the lanes say "500 of your N sessions", and the moons and the constellation say "of the 500 drawn". One line gives agent-hours side by side ("3,203 agent-hours in 1,161 clock hours"). One line under the agents-started-agents beat carries Two Voices ("About 4 in 5 instructions your agents got came from other agents"): the smarter mode's number when it ran, otherwise the rules' range | `fleet`, `agentWork.minutesSummed`, `agentWork.minutes`, `voices` |
| 5 | How your year changed | "For every hour you were there, your agents worked N." See **How your year changed** below | `timeline` |
| 6 | Trust | "Every red flicker is you stepping in." Interruptions placed on their days; they come from session records, so they are right in any language. It never claims the rest ran alone, because the person was present for part of the agents' time. With the smarter mode on and its result ready, Trust adds the share of the person's messages that were corrections, as a range from the sample ("about 1 in 6 of your messages, 14–22%"). That range is never placed on days and never shown as an exact count. Without it, Trust shows no correction number, and the honesty line says that corrections need the smarter mode. It never claims or implies "you never stepped in". See **Corrections** under the smarter mode | `trust` |
| 7 | What it built | Projects as bodies, then the shipped counters (commits, PRs, test runs and files edited). Only counters above 0 are drawn, and that beat is skipped if fewer than two are | `projects`, `shipping` |
| 8 | Your constellation | The fleet's bodies freeze and join into a mark, which gets its name and tagline | `fleet.peakDay`, `archetype` |
| 9 | The card | Name, the two biggest numbers, "while you were away" and `npx wywa`, with the share actions | everything SAFE |

**The look, locked 2 December.** The owner grilled every screen and locked a design for each (deck rounds 30 November to 2 December; reference prototypes kept with the grill notes, outside the repo).

- **Pure constellation.** Every structure is drawn as crisp WebGL starlight. No solid vector lines (`stroke`, `strokeRect`, `strokeText`, hairlines, chips), no opaque `fillRect` masks, no CAD brackets or pointer sticks, no fuzzy fog clouds. Text is the only non-star mark.
- **Continuity.** Each scene opens on the previous scene's settled final frame with no jump. Counts animate in step with their stars igniting. Clocks are 24-hour everywhere. Each scene has exactly one bloom peak (`Beat.light`). Reduced motion shows every scene's settled state.
- **Both stages:** 16:9 (1920 × 1080) and 9:16 (1080 × 1920).

| # | Scene | Design | About |
|---|---|---|---|
| 1 | Your sky | **Ignition cascade.** Title (1.4 s), then a warm clockwise fuse as the prompt count climbs (spark, 2.8 s), a cool outward launch (eruption, 2.5 s), and lights-out on the hours without you, the bloom (alone, 3.2 s). Keeps the no-time-alone and no-agent-records branches and the records-gone line | 9.9 s |
| 2 | Your clock | **Binary helix.** A standing 3D double helix, 00:00 at the top to 24:00 at the bottom, seven weekday threads; peak hours (3.8 s), then the helix tips forward for the overnight hours, the bloom (3.8 s). The latest night is a pulsing gold star with a 20 px dark clearing | 7.6 s |
| 3 | While you were away | **Launch spiral.** The night strand dissolves into one warm prompt star at the eye of a shallow tilted whirlpool; the longest run spirals out (1.6 to 3.4 turns, never crossing), cooling from warm to ice-white with hour and 5-minute jewels, and blooms on landing. "Your median run: N min." in full ink. No tool-kind legend | 7.7 s |
| 4 | The fleet | **Star armada.** Lanes: a perspective wall of parallel dotted star-streams with a vertical beaded chord at the peak minute, the agent-hours line and the honest 500-cap line ("1 session on your busiest day." when there is one). Moons: it folds into a tilted 3D star system; the deepest delegation chain sweeps out as a spiral arm, the bloom. Explains sessions without parent links; carries the Two Voices line and the agent note | 10.6 s (5.2 + 5.4) |
| 5 | How your year changed | **Crystal colonnade.** A hexagonal crystal tower per qualifying month (a one-hour warm base drum, then glowing icy hour rings) on a dotted floor; the camera swings from a raking angle to square-on at rest. Longest runs reach forward along floor runways; model marks are 4-point sparks with dotted threads. The rule and words are as below | 6.4 to 8.1 s |
| 6 | Trust | **Crimson rift.** A steep one-point canyon with recent months nearest: a warm prompt ridge, a cool two-bank river, a pale dotted seam where records exist, and deep-crimson bolts striking into beaded stacks for interruptions; a calm gold-and-ice crest when there are none. Copy is `trustCopy` word for word | about 4.6 to 7.7 s, by the data (a guide, not a limit) |
| 7 | What it built | **Ringed worlds, then a step ziggurat.** Projects: the top 5 as tilted ringed planets (a warm dotted globe for prompts, cool terraced rings for time alone), a distant moon band for the rest, and a counting total. Ship (only with agent records and at least two counters above 0): a five-course isometric crystal pyramid (files edited as faces, commits as rims up to a summit jewel, PRs as ice bridges, test runs as mint currents), entering from the ringed worlds. Honesty line: "Counted from the commands and edits your agents ran." ("…the commands your agents ran." when no files were edited). No looping pulse on the final frame | 9.2 to 9.95 s |
| 8 | Your constellation | **Star loom.** A tilted astrolabe plate inside counter-rotating rings; the warm root star lights first, then braided starlight threads weave out hop by hop with 4-point flares (join, 4.0 s). The plate tilts front-on, every vertex locks to the canonical mark, and the name and tagline land on the bloom (name, 5.6 s). The year ring first appears on the card, as in the locked prototype | 9.6 s |
| 9 | The card | **Blended dial.** The loom's mark glides whole into the card while the plate rim becomes one continuous 60-tick dial with 12 month jewels, the year ring nested inside the ticks. A full sweep sends a light ray from the root star down every thread (1.15 s, with a 40% echo at 4.3 s). Type sits left or below, with a star-beaded divider and the open `( npx wywa )` rail, clear of the share buttons. The link note says what posting uploads and how to make a full share link. | 6.0 s |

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

**Rules for every scene:**

- **History older than 30 days.** When `coverage.partial` is true, every scene that reads agent work labels its range ("agent work since 8 Oct"). When a tool lost records, one line names the date they start ("Claude Code's records before 28 Aug are gone"), from `sources[].sessionsFrom`. Prompts still cover the year.
- **Light users.** If `fleet.peakParallel.sessions` is under 2, the fleet becomes "one at a time". With no agent-started sessions there are no moons. If the upper end of Two voices is under 5%, its line in the fleet is left out. If there are no interruptions and no correction range, Trust says the person never had to stop an agent, and says nothing about corrections. A recap with one source, one model and ten prompts plays without a broken frame.
- **The 500 cap.** The engine still draws at most 500 sessions for the peak day (`FLEET_MAX`). It now also records that day's true session count, and how many the person and the agents started, beside the 500 drawn (`fleet.peakDay.total`, `fleet.peakDay.startedByPerson`, `fleet.peakDay.startedByAgents`). No line may state the cap as the count.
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
- **The then-and-now card** (decided 30 November): the first month shown in "How your year changed" against the last, as three pairs: agent hours for every hour you were there, the longest run, and most agents at once. It comes in the same three sizes and is made with personal text hidden. In v1 it is written to the output folder only. It is not uploaded to the share link, and the clips don't change.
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

**By default, nothing is uploaded.** Opening a post uploads only the wide card, the post numbers, the year and the constellation. The command adds the preview link on its own line, prints a delete command, and opens X or Bluesky with the post written. Opening compose can publish the card even if the person closes the tab. The wide card can show a second number, the year, an activity ring and the start date of partial records. It carries no personal text. Later posts in the same run reuse it, or reuse a full share link if one already exists.

The story opens a tab on the CLI's loopback listener while the terminal is active. The CLI handles the upload and redirects the tab to compose. The story can draw the selected card for the clipboard when the terminal is unavailable. If an upload fails, times out, or is disabled, the terminal opens compose with the original text and offers the card to paste. A non-interactive run cannot upload a card.

Card previews and full share links share the per-address limits and the daily cap of 50,000 creates.

**The ready post,** approved by the owner on 24 November:

> While I was AFK, my agents worked {H} hours without me, {N} at once at their peak.
> My constellation: {name}.
>
> What did yours run while you were away? npx wywa

With no alone time, the first line is "My agents ran {N} at once." With no agent records, it is "{P} prompts to my coding agents."

**The full share link**, only when the person asks (`npx wywa --link` or `l` in the terminal):

- **Confirmation first.** The command lists exactly what will upload: the three cards, the clip, the clip's first frame as a small still (the link page's poster, so the page paints without fetching the video), and a small SAFE JSON of the numbers the link page shows. It uploads only after a yes.
- **What it returns:** a link, plus a deletion token printed once.
- **Link host.** Creation and deletion by ID default to `https://whileyouwereaway.dev`. Set `WYWO_LINK_ENDPOINT` to override the host or set it to `off` to disable both kinds of link. Automated runs use loopback or `off`.
- The upload client sends post previews and full share links. The Linux encoder downloader contacts Cisco after approval. Both kinds of link expire after one year.

## The engine

Command: `wrapped scan [--from DATE] [--to DATE] [--claude-dir DIR]... [--codex-dir DIR]... [--t3-db FILE] [--only-dirs] [--out FILE]`. The default period is the current calendar year up to today.

**Sources:**

- **Claude Code:** session transcripts and their `subagents/`, plus `history.jsonl` from every Claude home. A history entry carries `display`, `project`, `sessionId` and `timestamp`. Never read or keep `display` or `pastedContents` beyond the rules that classify a prompt.
- **Codex:** `sessions/`, `archived_sessions/` and `history.jsonl` (`session_id`, `ts`), from every Codex home.
- **T3 Code:** its own database (`userdata/statev2.sqlite` under `T3CODE_HOME` when that holds one, else `~/.t3/userdata/statev2.sqlite`), read-only. It is used for who started each session and who sent each message. Read it directly, with no intermediate file.
- **Pi:** sessions under `~/.pi/agent/sessions/` (or the folder Pi's own settings name), plus the subagent sessions in a Pi extension's subagent folders (`state/<extension>/subagents/`). Pi sessions T3 Code ran are linked to T3's record by file path and counted once. Forked sessions skip the records they copied from their parent.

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

**When stdout is not a terminal,** as when an agent runs it: no prompts, the tab opens, and only file paths are printed. Numbers go into an agent's context only behind a flag, because that context leaves the machine with the next model call.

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

## The smarter mode (opt-in)

Decided 25–26 November. Three layers:

1. **Rules** count everything, as today, and pick a seeded random sample of about 300 user-role messages.
2. **The person's own agent** (`claude` or `codex`, whichever is signed in) judges only that sample, on what rules can't read. For each sampled message it labels `person`, it also judges whether the message is a correction, reading the agent's message just before it as context (see **Corrections** below). It returns counts and ranges, never text. Each message goes only to the agent that originally received it: Claude Code text to `claude`, Codex text to `codex`, and T3-hosted sessions to the agent that ran them.
3. **The same agent writes agent notes** from a facts pack (SAFE numbers by default; project names, each project's stack, tool mix and shipping when the person allows): a line per scene, a tagline, per-project summaries and a few insights. A project's name goes only to an agent that already worked on that project: Claude Code or T3 sessions run by Claude for `claude`, Codex or T3 sessions run by Codex for `codex`. Every other project goes under a neutral label ("project 3") with its numbers only. Decided 26 November.

**What changes at launch.** The smarter mode refines who wrote what in Two Voices and estimates how often the person corrected an agent in Trust. Kind of work stays out of the story.

**Corrections.** Decided 29 November by the owner (decisions 21 to 24).

- **What counts.** A correction is the person stepping in because the agent got it wrong: a mistake, something broken, not what they asked, or too far. Changing course after the agent did what was agreed ("that works, but let's try B") is not a correction. The agent's prompt uses these words.
- **Pasted text.** The correction estimate counts pasted text as part of the person's message.
- **What the agent sees.** Each sampled `person` message, with the agent's message just before it in the same session, trimmed to its first 200 and last 450 characters. Each message and its context go only to the agent that originally received them, as for Two Voices. The engine adds the context to the sample rows it already writes.
- **The range.** For messages the agent labels `person`, n is the number of messages, c is the number of corrections and u is the number it is unsure about. Use the lower bound of the 95% Wilson interval at c and the upper bound at c + u. Multiply both bounds by 0.87 and round outwards to whole percent. If n is under 60 or the range exceeds 15 points, Trust behaves as with the smarter mode off. The result is cached with Two Voices.
- **Where the rules count goes.** The engine still counts rule-found corrections for its own tests, but no scene, facts pack, agent note, archetype or share file reads that count. Share files carry no correction number of any kind, because they carry only what the rules make.

**Asking.** Once, on the first run, in the terminal while the scan runs (y / n / view exactly what's sent), and remembered. `--agent claude|codex|off` and the `a` key change it. Never asked when an agent runs wywa (the calling agent writes the notes itself) or when no agent is signed in.

**Timing.** The story never waits. The agent starts when the scan ends and runs in parallel. A scene uses its result if it's ready, the rules' result if not. Results are cached, so later runs have them from the first frame.

**Grounding.** Every number in an agent line must come from the facts pack or be simple arithmetic on two of its numbers. A line that fails is dropped and the template stays.

**History stays clean.** wywa's own agent calls are never saved as sessions: `claude --no-session-persistence` with `CLAUDE_CODE_SKIP_PROMPT_HISTORY=1`, and `codex exec --ephemeral` with history persistence off. The engine also skips any session that starts with the facts-pack marker.

**Share files** never carry agent lines. They stay exactly as the rules make them.

**Promise (README, terminal):** "With the smarter mode on, your own claude or codex reads a summary of your numbers and a sample of your messages. Each message goes back only to the service that already received it. Nothing goes to a service you don't already use."

The third sentence was "Nothing goes anywhere new" until 26 November. That overstated it, because the numbers summary covers the whole year and goes to one agent. The README and terminal quote this text word for word. The home page carries one line instead (decided 30 November): "The smarter mode asks your own Claude or Codex; nothing goes to a service you don't already use." The README keeps the detail. On 3 December the owner let the home page word its whole privacy promise its own way, under "We don't want your prompts.": "Turn on the smarter mode and it asks only your own Claude or Codex, never a service you don't already use." The facts stay those of the README and terminal, which keep their text.

## Not in v1

- A hosted folder-drop page.
- Installed agent skills or plugins.
- OpenCode, Cursor or Gemini CLI sources.
- Any third-party model reading the person's text. The smarter mode uses only the person's own agent. A relay on Cloudflare Workers AI (zero data retention) comes after it has been measured.
- Kind of work from the smarter mode. The owner's labelling pass did not validate it.
- Leaderboards or percentiles.
