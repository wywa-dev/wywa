# score

This folder makes the music for "while you were away" from each person's recap. A recap and a list of scene cues go in, and stereo PCM comes out at −16 LUFS integrated with the true peak at or under −1 dBTP. Every sound is synthesised: additive pads, FM bells, sine grains, plucks, a gliding tone, a drone, filtered air and a Freeverb-style reverb. It uses no samples and has no dependencies. The same recap and cues give the same bytes in Bun, Node and Chrome.

```sh
bun test                                   # behaviour tests
bun scripts/check.ts [recap.json ...]      # every fixture, story and clip cues: loudness, true peak, audible scenes, the arrival
bun scripts/determinism.ts && node scripts/determinism.ts   # same bytes across runs, step sizes and engines
bun scripts/bench.ts                       # generation time in Bun and headless Chrome (one browser, which exits)
bun scripts/listen.ts                      # WAVs and labelled spectrograms in ~/.cache/agent-wrapped/score/
bun scripts/build.ts                       # dist/score.js, dist/score-worker.js, dist/score-cli.mjs
bun src/cli.ts --recap R.json --cues C.json --out score.wav [--sample-rate 48000] [--pcm16]
node dist/score-cli.mjs ...                # the same CLI, bundled for Node
```

## Use

```ts
import { renderScore, createScore } from "score/src/index.ts";

const { left, right, report } = renderScore(recap, cues, { sampleRate: 48000 });

const job = createScore(recap, cues, { sampleRate: 48000 });   // the same samples, in steps
while (!job.step(6)) await nextFrame();
const score = job.result();
```

- `cues` is `{ scene, startMs, endMs }[]`. The output runs from 0 to the last `endMs`. The renderer skips cues that end before they start or whose times are not numbers. With no usable cues it returns zero samples.
- `report` holds the in-module loudness, true peak, sample peak, the gain and limiting applied, short-term loudness every 100 ms, and the key, mode and tempo chosen.
- `dist/score-worker.js` is a one-file worker: post `{ recap, cues, sampleRate }`, receive `{ left, right, report }` with both buffers transferred.
- The CLI writes 32-bit float WAV, or 16-bit PCM with seeded dither under `--pcm16`, and prints one JSON line.

## What each scene plays

The key comes from a hash of the recap's numbers (C to F), and the mode and tempo come from the archetype (Lydian for the Foreman and the Delegator, Aeolian for the Night Shift, Dorian for the Hawk and the Marathoner, and so on; 44 to 60 bpm). Alone hours make the pads and bells brighter, and overnight work adds reverb. The harmony moves I, IV and vi through the sky, the clock and the longest run, then the fleet's stacked voices over the drone, iii for the year, ii for Trust, V for what it built, and back to I at the constellation.

The story's scenes follow their locked beats (story/src/scenes/): each lays its beats out in seconds by the scene's own rules, fitted to the cue it is given, and each scene's one bloom swells the top three tones of its chord (the fleet's root, fifth and ninth). The clip's scenes keep their own timing, as shares of each beat.

| Scene | Sound, and the data that drives it |
|---|---|
| `sky` | A warm bell under the title. Your prompts as warm bells, one per doubling of the prompt count (3 to 12), round the year as the fuse sweeps it (1.5 s). The agents' hours as glass grains as they launch outward (5 × √hours, 8 to 160), placed by day; the alone hours return an octave up as the lights go out, and the bloom bell lands a second in. With no time alone the bloom lands on the launch; with no agent records, on the prompt count. |
| `clock` | One warm bell per weekday, loud as that day's prompts, and one glass bell per weekday, loud as its alone hours, as the helix winds in. With overnight work the helix tips forward at 3.8 s and the overnight hours count up as low glass bells (1 to 8, by log hours); the latest night is a low glass bell on its gold star, lower the later it was. |
| `out` | Your prompt ignites with a warm bell; the longest run is one tone rising as it spirals out from 1.45 s, by an interval set by its length, its tool kinds sparkling along it, and lands on the bloom at 5.2 s with a glass bell. |
| `fleet` | One pad voice per agent at the peak (up to 40), entering as the front sweeps the busiest day (0.95 to 3.3 s) in the order those sessions started, and a glass bell on the peak minute. With moons, glass grains in orbit as the star system turns (up to 80), and the deepest chain as falling warm bells hop by hop to the bloom. With fewer than two at once, one voice plays at a time over a soft chord. |
| `year` | How your year changed: a warm bell per month as its tower's crown lands, left to right from 1.3 s, higher the more agent hours that month had for each hour you were there (one scale for the year); the bloom on the last crown, then a glass bell per model generation marked (up to 6). With no month to draw, one bell. |
| `trust` | A soft pluck per strike (1.6 × √count, 3 to 12) as the front runs down the rift from 1.8 s, placed on their days, the bloom on the last. The strikes are interruptions; the rules' correction count is never read. With no interruptions, two long glass notes on the calm crest. |
| `built` | A low bell per world (up to 5) as it ignites, the biggest last. Then the ziggurat's layers in step with their counters: commits as grains, pull requests as glass bells, test runs as low plucks, all on log scales, and a glass bell on the summit's bloom. |
| `constellation` | The one arrival. A warm bell as your star lights, then one for each star as the threads weave out (6 to 16). The tonic chord with its ninth across three octaves swells over the first 48% of the scene to the name's bloom, where the archetype's three-note name plays. |
| `card` | A bell as the mark glides in, two on the bloom as the ray runs out from your star, a faint echo at 4.35 s, then the fade. |
| `clip-sky`, `clip-fleet`, `clip-constellation`, `clip-end` | The clip's scenes: the sky, the fleet, the constellation and the card as shares of each beat, with fewer events, quicker swells and a 0.3 s fade-in. |
| anything else | A neutral bed: the drone, air and an open tonic chord. |

Every repeated layer's gain falls as its count rises, so a heavy year gets more events at about the same level.

## Measured

On 24 November 2026 on a shared 12-core Apple silicon Mac, with other builds rendering.

**Same bytes.** No sample goes through `Math.sin`, `exp`, `pow` or `log`, whose last bit varies between engines. `src/math.ts` builds them from `+ − × ÷` and `Math.sqrt`, which round the same everywhere.

| Check | Result |
|---|---|
| Sample recap, story cues (74 s), whole twice and in 2 ms steps, Bun 1.4.4 and Node 26.13.1 | all identical, sha256 `b7315715bb11dac3…` |
| The same with the clip's cues (14 s) | all identical, sha256 `d65054e628a21e82…` |
| 80 s in headless Chrome 158 against Bun and Node | identical, FNV `07e6d26e` |
| Bundled `dist/score-cli.mjs` under Node against `src/cli.ts` under Bun, 80 s | identical WAV, sha256 `73f58b2c…` |

**Loudness and true peak.** The module measured these over the sample and the 52 edge recaps in `fixtures/` (`scripts/check.ts`, 106 renders, all pass):

| Cues | Integrated | True peak | Deepest limiting | Arrival above the loudest other moment (3 s short-term) |
|---|---|---|---|---|
| story | −16.00 to −16.05 LUFS | −1.30 dBTP | 0.4 to 3.0 dB | 1.8 to 4.1 LU |
| clip | −16.00 to −16.02 LUFS | −1.3 to −3.2 dBTP | 0 to 1.1 dB | 1.6 to 3.7 LU |

**The same, by ffmpeg.** ffmpeg 9.0.2 `ebur128=peak=true` measured the 16-bit WAVs from `scripts/listen.ts`:

| WAV | In-module | ffmpeg | Loudness range |
|---|---|---|---|
| heavy orchestrator, story (74 s) | −16.01 LUFS, −1.30 dBTP | −16.0 LUFS, −1.3 dBTP | 8.8 LU |
| heavy orchestrator, clip (14 s) | −16.00, −2.32 | −16.0, −2.3 | 6.5 LU |
| light Claude-only, story (68.6 s) | −16.03, −1.30 | −16.0, −1.3 | 8.1 LU |
| light Claude-only, clip | −16.00, −1.37 | −16.0, −1.4 | 6.3 LU |
| Codex-only, story (74 s) | −16.00, −1.30 | −16.0, −1.3 | 9.4 LU |
| Codex-only, clip | −16.00, −2.02 | −16.0, −2.0 | 6.2 LU |

**Generation time.** Each runtime rendered 80 s of 48 kHz stereo from the sample recap (`scripts/bench.ts`). These are the ranges over two or three runs while the machine's one-minute load was 16 to 23:

| Runtime | First render | Warm | Longest step in `createScore(...).step(8)` |
|---|---|---|---|
| Bun 1.4.4 | 0.92 to 3.04 s | 0.76 to 1.40 s | 12 to 13 ms |
| Node 26.13.1 | 1.19 to 1.44 s | 1.01 to 1.24 s | 14 ms, and 62 ms once |
| Headless Chrome 158 | 1.28 to 1.34 s | 1.05 to 1.32 s | 13.5 to 16.6 ms |

Under a load of 40 to 110 the same runs took two to seven times as long. The 80 s CLI peaks at 184 MB resident under Node. The type-check is clean under `tsc --strict --noUnusedLocals --noUnusedParameters`.
