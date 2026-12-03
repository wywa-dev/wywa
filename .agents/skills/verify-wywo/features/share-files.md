# The share files

While the story plays, the command renders two 14-second clips and three cards for posting, with personal text hidden. The output folder holds `while-you-were-out-<year>.mp4`, `while-you-were-out-<year>-vertical.mp4` and the `-wide.png`, `-story.png` and `-feed.png` cards. Each carries "while you were out" and `npx whileyouwereout`.

## Sub-features

- `share-clip` one H.264 stream per clip. The 4:5 clip is 1080 × 1350 at 60 fps (840 frames) and the vertical clip is 1008 × 1792 at 30 fps (420 frames). Each is 12 to 15 s with one AAC-LC or MP3 audio stream and at most 19,000,000 bytes.
- `share-encoder` on macOS both clips come from VideoToolbox.
- `share-cards` PNGs of exactly 1200 × 675, 1080 × 1920 and 1080 × 1350, with IHDR, IDAT and IEND chunks only and nothing after IEND.
- `share-look` the stills and cards show the constellation, its name, "while you were out" and `npx whileyouwereout`.
- `share-no-records` with no agent records, the cards carry the prompt count alone and neither clip's fleet beat makes a fleet claim (SPEC, No contradictions).

## How to get to it (user POV)

- Any `npx whileyouwereout` run writes them to the output folder; the command prints their paths, `f` shows them in Finder.

## Driving it with drive-share.mjs

Preconditions: a launched run, doctor passing.

- **Render.** `$S/vw verify exec --run $ID --name share --timeout 900 -- node $S/drive-share.mjs --run $ID` runs `node <clone>/cli/bin/wywo.js --no-open` into `<home>/out/share/while-you-were-out-<year>/` and checks the read guard.
- **Check.** Probes both MP4s with ffprobe and reads each PNG's bytes for its size and chunks.
- **Encoder.** Re-encodes each shape with the run's own `wywo-render clip --shape` and captures the encoder report in `encoder-feed.txt` and `encoder-vertical.txt`. The extra MP4 is deleted.
- **Look.** Pulls stills at 3.0, 6.9, 10.0 and 13.0 s at 540 wide and copies the cards into `captures/share/`. Open `clip-feed-13.0s.png` and `clip-vertical-13.0s.png` to check the end card's name, tagline, "while you were out" and `npx whileyouwereout`.
- **No records.** Plays the clone's `fixtures/edge/prompts-only.json` through `node <clone>/cli/bin/wywo.js --recap` into `<home>/out/share-no-records/`. Checks the story, three cards and both clips exist. Runs `wywo-render check <recap> --shape` for feed and vertical. Both reports must say the cards carry only `6,064 prompts you sent` and the fleet beat opens with "Their records are gone.". Captures include `no-records-check-<shape>.txt`, `no-records-clip-<shape>-6.9s.png` and the wide card.
- **Proof.** The drive records 27 checks, with both probes in `ffprobe.json`. Running `drive-share.mjs --run $ID --before` in a fresh folder fails all 11 file checks. The script tests also reject a clip in the old format, a misnamed vertical clip, a clip one byte over the cap and PNGs with wrong sizes or extra data.

## Gotchas

- `wywo-render` writes its report on stderr, not stdout.
- The MP4's bytes may differ between runs, because the OS encoder owns them; the frames before encoding repeat (render-native's `scripts/check.sh` checks that).
- `drive-share.mjs check DIR` runs only the file checks on any folder of share files, such as one the command wrote elsewhere for you.
