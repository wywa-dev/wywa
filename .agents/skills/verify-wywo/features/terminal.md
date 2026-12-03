# The terminal

In a terminal, `wywo` prints a one-line count, opens the tab, and stays with keys: `c` copies the wide card, `f` shows the clip in Finder, `x` and `b` open X's and Bluesky's compose windows with the post and copy the card, `l` makes a link, `q` quits. `--here` plays the clip in the terminal itself as pixels, over the Kitty graphics protocol or iTerm2's inline images, instead of opening a tab.

## Sub-features

- `terminal-count` the one-line count of prompts, sessions, homes and read time.
- `terminal-keys` `c`, `f`, `x`, `b` and `q` each ask the system for the right thing; `c` before the cards are drawn says so plainly.
- `terminal-post` the share files' paths and the post are printed once they are made.
- `terminal-brand` "WYWO" never appears.
- `terminal-here` `--here` draws the clip's first frame in a terminal that answers as Kitty or as iTerm2, and opens no tab.
- `terminal-player` the whole 14 s clip plays as frames in a Kitty terminal.

## How to get to it (user POV)

- `npx whileyouwereout` in a terminal; `npx whileyouwereout --here`; `npx whileyouwereout` with no browser to open (over SSH) tries the terminal by itself.

## Driving it with drive-terminal.mjs

Preconditions: a launched run, doctor passing. No GUI terminal is involved: `keys.py` and `pty-term.py` run the command in a pseudo-terminal.

- **Keys.** `$S/vw verify exec --run $ID --name terminal --timeout 1200 -- node $S/drive-terminal.mjs --run $ID` first runs `python3 <clone>/cli/scripts/measure/keys.py <home> -- node <clone>/cli/bin/wywo.js --only-dirs --claude-dir <home>/.claude --out-dir <home>/out/keys/while-you-were-out-<year>`. keys.py puts its own stand-ins for `open`, `osascript` and `xdg-open` first on `PATH`, presses c, f, x, b and q, and prints a PASS or FAIL line for each of its 13 checks, among them `f reveals the clip` (it saw `open -R` with the `.mp4`), `x opens X's compose window with the post` (an `x.com/intent/tweet` link carrying `npx%20whileyouwereout`), `q quits with exit 0`, `WYWO never appears` and `read only the synthetic home: 353 files read, 353 in the home`. The drive passes only with 13 or more PASS lines and no FAIL, then runs the read guard on the recap.
- **--here.** `python3 <clone>/cli/scripts/measure/pty-term.py --mode kitty --cols 160 --rows 50 --cell 16x32 --until-first-frame --json <capture> -- node wywo.js --here ...`, then `--mode iterm`. Checks: the first frame arrived whole with no frame errors (300 to 1,060 ms after Enter at load 4 to 34, 10 to 13 s at load 44 to 173; the time is reported, not judged), and the `open` stand-in was not called with `story.html`.
- **Player.** `pty-term.py --mode kitty ... -- <clone>/cli/vendor/<platform>/wywo-render play <recap> --exit-at-end`. Checks: exit 0 and frames from start to end spanning at least 13 s with no frame error (419 frames at 30 fps over 13.9 s at load 4; 138 frames at 9.8 fps over 14.0 s at load 173).
- **Proof.** `captures/terminal/keys.txt` (keys.py's lines and the final screen), `here-kitty.json`, `here-iterm.json`, `player-kitty.json`. Seen failing: `drive-terminal.mjs --run $ID --before` plays the clip in `pty-term.py --mode none`, a terminal that answers nothing: the player exits 3 with 0 frames and the check fails.

## Gotchas

- `pty-term.py` answers the terminal queries and reads every frame back but draws nothing; it is not Rex, Ghostty or iTerm2, which only a person checks by hand.
- The player drops late frames by design, so the frame count follows the machine's load (419, 375 and 270 frames in three runs); the check is the span and whole frames, not a count.
- With `--exit-at-end`, `wywo-render play` deletes its leftover frame files as it exits (`cleanup_temp` in `render-native/src/term.rs`), so the stand-in sometimes finds the last frame's file gone; the check allows that one file. `wywo --here` never passes `--exit-at-end`, so people do not meet it.
- Through the command in a terminal that answers nothing, `--here` opens the tab instead and then waits for keys, which `pty-term.py` cannot press: that path is left to `--before`'s player check.
- `keys.py` accepts only homes under the literal `/tmp/`, which is why the synthetic home lives there.
