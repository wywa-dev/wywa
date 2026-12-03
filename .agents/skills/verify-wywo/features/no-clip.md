# No clip on this machine

Where no licensed encoder can make the clip (a Windows N edition, Linux without Cisco's OpenH264, a broken VideoToolbox), `wywo-render clip` exits 4 with a one-line reason. `wywo` still writes the story and the three cards, tells the page there is no clip, prints the reason, and in a terminal offers the cards and no link.

## Sub-features

- `noclip-files` without a terminal: exit 0, the story and three cards on stdout, no clip written, stderr exactly `wywo: no clip: <reason>`.
- `noclip-page` `story.html` is told there is no clip.
- `noclip-keys` in a terminal: the reason printed, the keys reading `f show cards` and no link, `f` showing the cards, `l` saying a link needs the clip, the other keys as with a clip.
- `noclip-own-files` the run's files stay in its own folders and are gone afterwards.

## How to get to it (user POV)

- `npx whileyouwereout` on a machine whose renderer cannot make the clip. On a Mac VideoToolbox makes it, so the drive puts a stand-in renderer in front of the real one.

## Driving it with drive-noclip.mjs

Preconditions: a launched run, doctor passing.

- **Run.** `$S/vw verify exec --run $ID --name noclip --timeout 900 -- node $S/drive-noclip.mjs --run $ID` runs the clone's `cli/scripts/measure/no-clip.sh <home> --only-dirs --claude-dir <home>/.claude` with `TMPDIR` in the run folder. The script copies the built package with a stand-in `wywo-render` that exits 4 for `clip` and runs the real one for everything else, runs it without a terminal, then in `keys.py`'s pseudo-terminal with `WYWO_EXPECT_NO_CLIP=1`, and prints a PASS or FAIL line per check.
- **Checks.** no-clip.sh exits 0 with 20 or more PASS lines and no FAIL; keys.py's `read only the synthetic home` line passed; and nothing it made is left in `<run>/tmp` (`wywo-noclip.*`) or the home's `out/` (`noclip-*`).
- **Proof.** `captures/noclip/no-clip.txt`, the PASS lines. Seen failing: `drive-noclip.mjs --run $ID --before` runs it with `WYWO_NOCLIP_CONTROL=1`, so the real renderer makes the clip and no-clip.sh's checks fail.

## Gotchas

- The stand-in is the one production boundary here: everything but the clip's encoder is the real build.
- no-clip.sh used to write to the home's default folders and then delete every `while-you-were-out-*` folder in the home and its Downloads; since 6bf0d2f it writes only to its own `$TMPDIR` folder and `<home>/out/noclip-<that folder>/`, so two runs share nothing.
- The Linux path (no OpenH264, `--openh264 off`) prints wywo's own line instead of the renderer's reason; a Mac cannot run it, and `cli/scripts/measure/openh264.sh` is its container check.
