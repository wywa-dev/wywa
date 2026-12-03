# render-native

`wywo-render` makes the share files for "while you were out" from a recap (schema v1): two 14-second clips, three cards and the terminal player. It needs no browser, no ffmpeg and no network. Both clips use encoders whose patent licences someone else holds: VideoToolbox and AudioToolbox on macOS, Media Foundation on Windows, and on Linux Cisco's own OpenH264 binary, which the person downloads from Cisco. No H.264 or AAC encoder is compiled in. It draws the look in `look/constellation.json`, which is compiled in. Personal text is always hidden; the share files read SAFE fields only.

## Build

```sh
CARGO_TARGET_DIR=~/.cache/agent-wrapped/target-render-native cargo build --release
# binary: $CARGO_TARGET_DIR/release/wywo-render
# Linux and Windows, as cli/ builds them (cargo-zigbuild):
cargo zigbuild --release --target x86_64-unknown-linux-gnu.2.17   # and aarch64-unknown-linux-gnu.2.17, x86_64-pc-windows-gnu
```

The release profile uses fat LTO. Without it the Windows build imports all of Winsock (`WS2_32.dll`: `connect`, `getaddrinfo` and 24 more), even for a hello-world: that target's standard library is compiled without function sections, so the linker cannot drop its unused network code. LTO compiles the standard library's code with ours and drops it.

## Interface for `cli/`

| Command | What it does |
|---|---|
| `wywo-render cues [--out FILE.json]` | The clip's storyboard as `[{scene, startMs, endMs}]`, with the score's clip cue ids (`clip-sky`, `clip-fleet`, `clip-constellation`, `clip-end`), the same for every recap. Give it to the score. |
| `wywo-render clip RECAP --out FILE.mp4 [--shape feed\|vertical] [--audio SCORE.wav] [--cues FILE.json]` | 14 s of H.264 with AAC-LC sound (MP3 on Linux), up to 19 MB. `feed` is the default at 1080 × 1350 and 60 fps. `vertical` is 1008 × 1792 at 30 fps. Linux needs `--openh264 PATH`. |
| `wywo-render cards RECAP --out-dir DIR` | `card-1080x1920.png`, `card-1080x1350.png`, `card-1200x675.png`: exactly those sizes, IHDR, IDAT and IEND chunks only. The wide card keeps text out of its top and bottom 38 px, which X crops to make 2:1. The numbers are the ones every share surface leads with (`card::lead`, the rule of `share-link/shared/lead.mjs`, both held to `fixtures/lead.json`): time alone and agents at once; with no time alone, agents at once and agent time; with neither, prompts and agent time; with no agent records, the prompt count alone, centred. Time alone and agents at once are labelled in the clip's words, "hours without you" and "agents at once"; agent time with no time alone, "hours your agents worked"; prompts, "prompts you sent". The title line reads "while you were out · 2026", with the year `period.to` falls in. When the agent records cover only part of the period, a line between the numbers' labels and the rule says where they start, "agent work since 17 Aug", as the clip's sky does (`clip::coverage_line`). `npx whileyouwereout` is shaped with ligatures and contextual alternates off. When three months qualify for the story's "How your year changed" (`then_now::year_of`, a Rust copy of `share-link/shared/year.mjs`, the rule the story and the score read; the current month is the one `period.to` falls in), also `then-and-now-1080x1920.png`, `-1080x1350.png` and `-1200x675.png`: the months as columns of points, then the first month against the last in three pairs, agent hours for every hour you were there, the longest run and most agents at once, in the cards' title line and `npx whileyouwereout`. Its numbers are set in the title weight (400), not the cards' number weight (280): it is the only card with decimals, and at 270 px wide the lighter weight's point all but disappears, so 12.2 reads as 122 (orchestrator, 30 November). The headline pair keeps a cap height of 18 px or more in a 270 px-wide thumbnail (`the_headline_pair_stays_legible_at_270_px_wide`). `bun scripts/then-now-agree.ts <wywo-render> [DIR]` holds its numbers to that shared rule on every generated recap (62 of 62 agree, 48 make the card, with six made-up years, 30 November). |
| `wywo-render play RECAP [--stats FILE.json] [--audio SCORE.wav]` | Plays the clip in this terminal. |
| `wywo-render probe [--out FILE.json]` | What this terminal answered. |
| `wywo-render openh264` | Linux only: the library `clip --openh264` accepts on this architecture, as `{"file", "sha256", "url", "bytes"}`: Cisco's file name, its SHA-256 once decompressed, the HTTPS address of the `.bz2` on Cisco's server, and that download's size. `cli/` downloads it after the person says yes, so the hash it checks is this one. |

Run `cues`, generate the score WAV and pass it to `clip --audio` for each shape.

Exit codes: 0 done; 2 error (the message is on stderr); 3 the terminal cannot draw images (`play` and `probe` only; `play` draws nothing and writes nothing to stdout); 4 this machine cannot make the clip (`clip` only: one line on stderr says why, and nothing is written, not even `--cues`).

Files are written as `NAME.part` and renamed when whole.

Other options:

- `clip`: `--kbps N` (defaults to 10,000 kbit/s, with a lower rate on retry if the file exceeds 19 MB), `--audio-kbps 160`, `--threads N`. macOS: `--profile high|main|baseline`, `--encoder auto|software` (software is the path a Mac with no hardware H.264 encoder takes). Linux: `--openh264 PATH`.
- `play`: `--fps 30`, `--proto auto|kitty|iterm`, `--medium auto|file|direct`, `--max-height PX`, `--threads 3`, `--exit-at-end`.
- Every command: `--look FILE` reads another look.

The WAV can be 16, 24 or 32-bit integer or 32-bit float, mono or stereo, 44.1 or 48 kHz. It is cut or padded to 14 s. The encoder's priming is taken off the front (AudioToolbox's, and MP3's 1,057 samples), so decoded audio lines up with the WAV to the sample. On Windows, Media Foundation's AAC priming is not taken off: it has not been measured there yet (`scripts/sync.ts`).

Development commands: `frame`, `shots`, `hashes`, `bench`, `contact`, `check` and `marks` (see `wywo-render --help`). `frame`, `shots`, `hashes`, `bench` and `check` default to `vertical` and accept `--shape`. `marks RECAP... [--out FILE]` writes each recap's mark as JSON, byte for byte what the story's `bun scripts/marks.ts` writes.

`cargo test --release` holds the mark to `tests/marks/golden.json`: the sample, every recap in `fixtures/edge/`, and `tests/marks/recaps/`, four synthetic recaps with `sessionIds` absent, matching the peak, naming other sessions, and invalid. The story's `bun test` holds its mark to the same file. To change the mark, change both modules, then write the file again with `cd ../story && bun scripts/marks.ts --set --out ../render-native/tests/marks/golden.json`.

## The encoders

On every platform the finished MP4 is rewritten with `moov` in front of `mdat` (`src/faststart.rs`), each chunk offset moved by `moov`'s size, so a browser starts the clip from its first request instead of first asking for the file's end. It runs once the clip is within the size limit, Media Foundation's file included. The samples and the file's size do not change; `scripts/probe-clip.mjs` checks the order in every clip job.

### macOS: VideoToolbox and AudioToolbox

- **Video:** H.264 High (CABAC), no B-frames, a key frame every 2 s, BT.709 limited range in the VUI, from NV12 pixel buffers. The `mp4` crate writes no edit list, so frames go in presentation order. The target is 10,000 kbit/s, with a one-second window capped at 1.5 times the target.
- **Hardware or software:** VideoToolbox uses the hardware encoder when the Mac has one and falls back to its software encoder when it has none (`kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder`, on by default since macOS 10.15, per the SDK header). When the hardware session fails, the clip is encoded again in software.
- VideoToolbox puts a user-data SEI carrying an encoder counter on the first frame. It is dropped, so the MP4 is byte-identical across runs whenever the encoder's pictures are.
- **Which macOS:** 10.15 or later on Intel, 11.0 on Apple silicon, as Node 18 needs. `.cargo/config.toml` sets `MACOSX_DEPLOYMENT_TARGET`: at Rust's x86_64 default, 10.12, the SDK links CoreMedia as `@rpath/libswiftCoreMedia.dylib`, which no Mac can then find. `scripts/macos-links.sh` holds each build to system libraries and that minimum (release's `mac` job for both, `Checks`' for arm64). The darwin-x64 build is cross-compiled on Apple silicon and first runs in release's `macos-15-intel` smoke.

### Linux: Cisco's OpenH264, MP3 sound

- `--openh264 PATH` loads Cisco's library through the `openh264` crate's `libloading` feature, without its `source` feature, so no OpenH264 is compiled in. Before loading, the file's SHA-256 must be Cisco's for this architecture:

  | Architecture | Cisco's file | SHA-256 |
  |---|---|---|
  | x86_64 | `libopenh264-2.7.0-linux64.8.so` | `1522f873a482923c5ec018a4415e1866898197528828c50f90fd300c94620df3` |
  | aarch64 | `libopenh264-2.7.0-linux-arm64.8.so` | `9ac664b0154fd0868491c2a904397b8a05779874c0603b8b1f16ad15de1ffd82` |

  Source: [Cisco's 2.7.0 release](https://github.com/cisco/openh264/releases/tag/v2.7.0) and each file's `.signed.sha256.txt` on `ciscobinary.openh264.org`. The decompressed downloads hash to these values, which are also in `openh264-sys2` 0.9.10's `hashes-2.7.0.txt`.
- With no path, an unreadable file, or another file (the other architecture's included), `clip` exits 4 with the reason.
- **Video:** Constrained Baseline at a target of 10,000 kbit/s.
- **Sound:** MP3, 160 kbit/s CBR, from [`audio2mp3-core`](https://github.com/reynierlabaut/audio2mp3-core) 0.2.0 (MIT OR Apache-2.0, safe Rust, no dependencies; its README calls it a clean-room implementation of ISO/IEC 11172-3 with no code from LAME, shine or FFmpeg, and its tables come from minimp3, which is CC0). Its 1,057-sample delay is taken off the front. The `mp4` crate writes audio only as AAC, so the finished file's `esds` is rewritten to MPEG-1 audio (object type 0x6B, no decoder-specific info), with the same fields ffmpeg writes. Apple's AudioFile API (`afinfo`) opens neither this nor ffmpeg's own MP3 in MP4; ffmpeg decodes both.
- Without `--audio`, the clip is silent.

### Windows: Media Foundation

- `mfplat.dll` and `mfreadwrite.dll` are loaded from System32 when `clip` runs, not imported, so the binary still starts, and makes cards, on an N edition. `clip` first asks `MFTEnumEx` for an H.264 and an AAC encoder; when either is missing, or Media Foundation is, it exits 4 with one line naming the Media Feature Pack.
- The sink writer encodes and writes the MP4: NV12 in, H.264 High, a target of 10,000 kbit/s, no B-frames, a key frame every 2 s, BT.709; AAC-LC at 160 kbit/s from 16-bit PCM. It may pick a hardware encoder; if setting that up fails, the clip is encoded again without hardware encoders.
- **Not run:** there is no Windows here. It cross-compiles with `cargo zigbuild --target x86_64-pc-windows-gnu`. On a Windows runner:

  ```sh
  wywo-render cues --out cues.json
  bun score/src/cli.ts --recap fixtures/recap.sample.json --cues cues.json --out score.wav
  wywo-render clip fixtures/recap.sample.json --out clip.mp4 --audio score.wav   # exit 0, or 4 with the reason on stderr
  ffprobe -v error -show_entries stream=codec_name,profile,width,height,r_frame_rate,nb_frames:format=size clip.mp4
  bun render-native/scripts/sync.ts clip.mp4 score.wav                            # lag 0 is in sync
  sh render-native/scripts/feed-check.sh feed clip.mp4 feed                            # needs ffmpeg with libx264 and bun
  ```

## The clip

| Scene | ms | On screen |
|---|---|---|
| `clip-sky` | 0 to 4,200 | Your prompts as warm points and your agents' work as cool points, round the year; alone hours brighter. Headline: hours alone. The number is sized so its corners keep a 56-unit gap inside the warm ring's busiest inner edge, the gap three digits have at 150 on 4:5, up to 150 on 4:5 and the look's 220 on vertical; a number that cannot keep it at the 96 px minimum widens the ring instead. Frame 0, which feeds show before play, is already a poster: the year lit at 70%, the headline and its line on screen, "while you were out" at the top in 52 px, and `npx whileyouwereout` at the bottom; a sweep then brightens the year. |
| `clip-fleet` | 4,200 to 7,800 | The same points gather into the sessions working at the peak, round a warm "you". Headline: N at once, or "One at a time"; with no agent records, "Their records are gone." and "Your prompts still cover the year.", with no fleet claim. Agent-started sessions orbit their parents. Under it, the subagents on record, `totals.subagentSessions`, the count the story's moons beat gives: "Your agents started 306 subagents in all." on the sample |
| `clip-constellation` | 7,800 to 11,000 | The bodies freeze and join into the mark, which flares and gets its name. |
| `clip-end` | 11,000 to 14,000 | The mark, its name and tagline, "while you were out · 2026" with the recap's year (fitted to the width from 100 px: 85 on the sample) and `npx whileyouwereout` (76 px), all on screen for the whole 3 s. |

Until the end card, `npx whileyouwereout` stands in a warm outline at 56 px along the bottom of every beat, so a viewer who scrolls past at 3 s has seen the command.

**Colours** follow `roles` in `look/constellation.json`, as the story, its Copy card and the link page do: the archetype's name is warm, a number takes the colour of what it counts (prompts warm; agent time, time alone and agents at once cool), and the person's star in the mark is warm.

**The cards' ring of the year** is drawn day by day. With fewer than 60 active days (`card::RING_SPARSE`), each day's points gather softly round its middle, fewer of them, instead of filling a hard-edged block of the ring.

**The mark** (`src/mark.rs`) is the story's `story/src/mark.ts`, ported step for step: the same stars, lines and warm star for the same recap, rounded to a grid of 10,000 units per unit, with integer arithmetic and IEEE `+ - * /` and `sqrt` only, and sine by polynomial. Up to 14 of the peak day's sessions: the deepest delegation chain, then the sessions working at the peak (`fleet.peakParallel.sessionIds`, or those running at `peakParallel.at` when the recap has no ids), then the most descendants and the longest runs, each with its parent. Started sessions sit off their parent, the rest round a ring by start order and time of day. Lines are parent links, a minimum spanning tree and two short loops. Fewer than 6 sessions: the busiest days; fewer than 3 busy days: the busiest hours of the week. The fleet beat also takes its bodies from `sessionIds` when the recap has them, and each body's points gather on its own star.

**Archetype names and taglines** come from `copy/archetypes.json`, compiled in, the file every surface reads. An id it does not name draws "Your constellation" with the first evidence that repeats no number on screen.

## The terminal player

It asks the terminal with the Kitty graphics query, XTVERSION, `CSI 16 t`, `CSI 14 t` and device attributes. It plays over Kitty if that answers. Otherwise it uses iTerm2 inline images when the terminal names itself iTerm2 or WezTerm. The player draws frames at the terminal's pixel size and refits the portrait 75 ms after the last resize signal. Kitty frames go through a temporary file when the terminal can read one, and inline zlib otherwise. iTerm2 frames are PNG, capped at 960 px tall. There is no text-art fallback.

`--stats` writes the protocol, the terminal's name, the cell and image sizes, the times to the first frame written, acknowledged (Kitty's OK) and parsed (the device-attributes reply after it), the frame rate, and the late and dropped frames.

**A check in Rex, by a person at the screen.** From the repo's top, run this in a Rex window you are looking at, then read the stats file:

```sh
"$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex" run --keep-open -- ~/.cache/agent-wrapped/target-render-native/release/wywo-render play "$PWD/fixtures/recap.sample.json" --stats /tmp/wywo-rex-stats.json
```

`scripts/rex.sh RECAP OUT-DIR` does the same in a block nobody is looking at, without taking focus, and closes its window. It collects stats only and takes no screenshot.

To compare the Kitty raster cap, run this from the repo root in a visible Rex pane large enough to show a portrait taller than 960 px.

```sh
sh render-native/scripts/rex-ab.sh
```

The script plays the same synthetic recap twice in that pane. Press any key after A to start B. A draws at native resolution. B sets `WYWO_HERE_MAX_PX=960` and keeps the picture in the same cells. The cap is off by default. To try it in the full command, run `WYWO_HERE_MAX_PX=960 npx whileyouwereout --here`.

## Scripts

- `scripts/check.sh [SCORE.wav]` checks frame repeatability, MP4 format and size, and headline heights on both shapes. It checks sound sync when given a WAV and compares the cards and constellation marks. Set `SHAPES=vertical` to run just the vertical clip checks.
- `scripts/feed-check.sh feed|vertical CLIP.mp4 OUT-DIR` re-encodes at 2 Mbit/s and compares star counts on 11 frames. Feed uses 720 × 900 with 270 × 338 thumbnails. Vertical uses 720 × 1280 with 270 × 480 thumbnails.
- `scripts/contact.sh RECAP STORY-DIR OUT.png`: this renderer's frame of each beat above the story's. STORY-DIR holds `sky.png`, `fleet.png`, `constellation.png` and `end.png` at any size; the native frames are taken at 3.0, 6.9, 10.0 and 13.0 s. The story's `bun scripts/contact.ts OUT-DIR RECAP...` writes those four frames for each recap.
- `scripts/rex.sh RECAP OUT-DIR [play options]`: stats from a Rex block.
- `bun scripts/sync.ts CLIP.mp4 SCORE.wav [--at SECONDS]`: the clip's decoded sound cross-correlated with the WAV round a cue (0 samples' lag is in sync), and the SHA-256 of the decoded PCM.
- `scripts/samples.sh SCORE.wav CISCO.so OUT-DIR [RECAP]` makes both shapes for the real-upload check. The Mac clips carry AAC. A Debian arm64 container without network access renders the Linux clips with MP3 and with no audio.

## Measured

The original 1080 × 1920 clip on an Apple M6 Mac, 12 cores, macOS 27, 24 November 2026, with synthetic recaps (`fixtures/recap.sample.json` unless named). The machine was shared, with one-minute load between 11 and 115 during these runs, so times vary between runs.

| What | Result |
|---|---|
| Clip, 840 frames with AAC (VideoToolbox hardware) | 3.8 to 14.6 s over the 53 recaps at load 9 to 45; the sample 4.4 to 9.5 s |
| Clip, software encoder | the sample in 13.9 to 19.9 s |
| Clip, Linux arm64 with Cisco's binary, in Debian with no network | 7.2 to 11.6 s |
| Rendering alone | 840 frames in 4.0 s on 8 threads; 22 ms a frame on one thread (median) |
| Peak memory, clip | 703 MB on 8 threads, the most over the 53 recaps |
| Clip size | the sample: 6.55 MB on macOS (H.264 High at 6,500 kbit/s, AAC); 5.77 MB on Linux (Constrained Baseline at 4,000, MP3), 5.48 MB silent. All 53 recaps (the sample and `fixtures/edge/`) at most 7.83 MB (`codex-only`) on the first encode; one recap's size varied by up to 4.4% between runs |
| Quality, Y plane against the renderer's own frames at the 11 feed-check times | VideoToolbox High at 6,500: SSIM mean 0.9928, worst 0.9686, PSNR 47.7 dB, worst 39.7; Main 0.9927, 0.9685; Baseline 0.9918, 0.9632 at 7.40 MB; the earlier OpenH264 Baseline clip at 5.77 MB: 0.9877, 0.9502; the software encoder at 6.93 MB: 0.9823, 0.9242 |
| Cards | 1.1 to 1.5 s for all three |
| Repeatable | 840 of 840 frame hashes the same as before VideoToolbox (RGBA `67c6c5fdf18f6b43`, the encoder's I420 input `d284cf307d3e782f`); decoded PCM identical across runs (AAC and MP3); the sample's MP4 byte-identical three times on macOS and twice on Linux, its decoded frames identical; the cards byte-identical twice. The Linux arm64 frames hash differently from macOS (`71889c5dd379860b`) |
| Audio sync | `scripts/sync.ts`, round the 4.2 s and 7.8 s cues: 0 samples' lag with AudioToolbox and with MP3 |
| `moov` in front, 3 December | On share-link's page in headless Chrome as a phone (390 × 844, DevTools' Slow 4G, 4× CPU), tapped after the page loaded: the clip's first frame 1,316 ms after the tap (1,309 to 1,338, five runs, one request) against 2,673 ms (2,669 to 2,677) with `moov` at the end, which took three requests. On Linux x86_64 through Cisco's binary, both shapes: the same size, `mdat`, decoded frames and PCM as before, byte-identical from run to run, and no change in clip time |
| Headline height | 154 to 164 px on the 1080-wide frame, on all 51 recaps in `fixtures/` |
| Marks | 53 recaps (the sample and `fixtures/edge/`), 53 different marks, including `twin-a` and `twin-b`; four from the busiest days or hours (`few-bodies`, `light-ten`, `prompts-only`, `single-prompt`). `cargo test --release` and the story's `bun test` both give `tests/marks/golden.json` (57 marks) byte for byte, and `check.sh` compares the two writers' output with it |
| Light and odd recaps | every recap in `fixtures/edge/` renders a frame of each beat and the three cards with no error |
| Feed stand-in, 720 × 1280 at 2 Mbit/s | the macOS clip: worst frame kept 67% of its stars, the rest 71% to 90%; the Linux clip: worst 69%, the rest 72% to 93%. The headline, the name, the phrase and the command read in the 270 × 480 thumbnails |
| Network | no socket, connect or resolver import on any of the five targets (`cli/scripts/measure/symbols.sh`). Linux used to import `socketpair`, `sendmsg` and `recvmsg`: crossterm's `terminal::size()` runs `tput` when its ioctl fails, and Rust's `Command` brings those in; the player now reads the size by the ioctl alone. Windows lost Winsock to LTO |
| Other platforms | builds for x86_64 and aarch64 Linux and x86_64 Windows (`cargo zigbuild`), and x86_64 macOS. Linux arm64 runs here in a container; the others do not run here |

Terminal player (`--stats`):

| Terminal | Route | Image | Frame rate | First frame |
|---|---|---|---|---|
| Rex, block not shown (80 × 24 cells of 8 × 16) | Kitty, temp file | 208 × 368 | 30.1 at `--fps 30`, 60.1 at `--fps 60`; no late frames | written 4 to 10 ms after start, acknowledged 25 to 49 ms after start |
| Stand-in, 160 × 50 cells of 16 × 32 | Kitty, temp file | 896 × 1568 | 30.0; no late frames | received at 70 ms |
| same | Kitty, inline zlib | 896 × 1568 | 24.0; 392 KB a frame | 81 ms |
| same | iTerm2 PNG | 544 × 960 | 10.2; 108 KB a frame, limited by the stand-in reading about 1 MB/s | 203 ms |

The stand-in is `cli/scripts/measure/pty-term.py`. It answers the queries and reads every frame back but draws nothing, and it is not a real terminal. No real terminal has been seen drawing this clip at its real size yet.
