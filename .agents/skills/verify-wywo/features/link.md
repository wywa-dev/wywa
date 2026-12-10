# The optional link

Only when the person asks, with `l` in the terminal or `--link`, `wywa` lists exactly what would upload (the clip, its first frame as the page's still, the three cards and the numbers on them), asks, and only after a yes uploads them and prints a link and a delete token, once. The link's page unfurls in X, Bluesky and LinkedIn. The drive uses share-link's local stand-in.

## Sub-features

- `link-ask` `l` summarises the files (including `poster  the clip's first frame`) and numbers, lets `v` open the exact manifest, and waits for a single keypress (`y` to upload, `n` or Enter to cancel); the still is gone again after a no.
- `link-no` a no uploads nothing.
- `link-yes` a yes makes a link and prints its delete token once.
- `link-page` the link's page answers with the wide card in its unfurl tags and `npx wywa` on it; the wide card is a 1200 × 675 PNG; the clip's poster is `still.jpg`, the clip's own first frame as a JPEG under 200 KB, and the clip waits for play (`preload="none"`); `share.json` holds numbers and no project name.
- `link-lead` the page's big numbers and its unfurl lead with the numbers the ready post leads with: time alone, or with none agents at once, or prompts.
- `link-commands` the page's commands read `npx wywa` and are set with ligatures and contextual alternates off.
- `link-nav` the link page (and the 404 gone page) links quietly to `/` and to the same GitHub repo URL as the home page, carries the one-line delete note for the maker, sets `referrer-policy: no-referrer`, and stays under a hash-only policy with no third-party requests. [Public repository](https://github.com/wywa-dev/wywa)
- `link-delete` the delete token deletes the link; its page answers 404 and nothing of it stays in storage.
- `link-guarded` a link goes only to the run's own stand-in on loopback.
- `home-page` the stand-in's `/` sets "The world your agents built while you were away" over the sky's canvas and gives `npx wywa`, the privacy promise and the GitHub link, under a policy of hashes with no `unsafe-inline` and no `data:`.
- `home-unfurl` its `og:image` is the host's own `/a/home-wide.png`, a 1200 × 675 PNG, with `twitter:card` `summary_large_image`.
- `home-fonts` the three faces it preloads (Jost and Instrument Serif, regular and italic) answer from `/a/` as `font/woff2`, `max-age=31536000, immutable`, under `font-src 'self'`.
- `home-sky` at 390 × 844 (touch) and 1440 × 900, the headline is set in Instrument Serif and the sky alone, with the words hidden, lights the page.
- `home-copy` the visible copy button puts `npx wywa` on the clipboard and says "copied".
- `home-clean` no request leaves the stand-in, no content security policy violation, no page error.

## How to get to it (user POV)

- `l` in the terminal once the clip is made; `npx wywa --link` in a terminal.
- The home page: `whileyouwereaway.dev` with no link, the first page most people see.

## Driving it with drive-link.mjs

Preconditions: a run launched with `--link`, doctor passing with the stand-in's four checks (group running, 127.0.0.1 only, HTTP answering, storage in the run folder).

- **Guard.** `$S/vw verify exec --run $ID --name link --timeout 900 -- node $S/drive-link.mjs --run $ID` checks the run's own endpoint with `linkGuard` before passing it as `WYWO_LINK_ENDPOINT`. The other drives start with the endpoint set to `off`.
- **Ask, no, yes.** `keys.py` runs the command in a pseudo-terminal with that variable set, presses `l`, waits for `Make a share link?` and `Press v to see the exact upload, y to upload, n to cancel.`, answers `n` (`Nothing was uploaded` for that full link), presses `l` and answers `y`, and waits for the full link and its delete command. The full link is printed after the star. The post keys ask once before uploading a preview card (`keys.py` answers `n`).
- **Lead.** Read the post's first line from `keys.py`'s screen and compare its numbers with the page's big numbers in order. All big numbers must be above 0, and `og:description` must give them word for word. The generated home posts "My agents ran 2 at once and worked 101 hours." The page leads with "2 agents at once, at their peak. 101 hours their agents worked."
- **Commands.** Every `<code>` on the page reads `npx wywa`, and the page's `.cmd code` rule holds `font-variant-ligatures:none` and `"liga" 0` and `"calt" 0`. Seen failing at 85c491c, whose rule was `font:inherit` alone.
- **Page and files.** `GET <link>` answers 200 with `<meta property="og:image" content="...wide.png">`, `npx wywa`, links to `/` and the home page's GitHub URL, the maker's delete line, a strict hash-only CSP and `referrer-policy: no-referrer`; in Playwright Chromium at 390 × 844 and 1440 × 900 those links and the delete note are visible, the copy button copies `npx wywa` and says "copied", and zero requests leave the stand-in with zero CSP violations or page errors; `GET <link>/wide.png` is a 1200 × 675 `image/png`; the `<video>`'s `poster` is `<link>/still.jpg`, a 1080 × 1350 `image/jpeg` under 200 KB, with `preload="none"` (seen failing at 87198ae, which had no poster and `preload="metadata"`); `GET <link>/share.json` holds none of the recap's project labels and no `projects` field. Second view: the stand-in's storage under `<run>/store` lists entries for the id.
- **Delete.** `DELETE <endpoint>/api/links/<id>` with `authorization: Bearer <token>` answers 200; `GET <link>` then answers 404 (still linking to `/` and GitHub), and no file of it is left in storage.
- **Proof.** `captures/link/keys.txt` (the token replaced by `<delete token, 43 characters, not kept>`), `page.html`, `share.json`, `link-phone.png`, `link-phone-full.png`, `link-desktop.png`, `link-desktop-full.png`, and 15 PASS lines. Seen failing: `drive-link.mjs --run $ID --before` reads the page of a link that does not exist yet and gets 404; the lead check failed on a run at 85c491c, the revision before the fix: post "My agents ran 2 at once.", page and unfurl "0 hours their agents worked without them. 2 agents at once, at their peak." The guard itself was seen refusing an unset endpoint, `https://whileyouwereaway.dev`, `https://example.org` and a loopback port that is not the run's.

- **Home page.** `--only home` drives it alone (`--only link` the link alone). Over HTTP: `GET <endpoint>/` with its `content-security-policy`, its `og:image`, and each preloaded font. Then Playwright's Chromium from the run's `story/`, with every request off the stand-in aborted and logged and an init script recording policy violations: at each size it checks both Instrument Serif faces with `document.fonts.check`, waits 6 s, hides the words through their style object and counts lit pixels (grey above 40, 100 or more; 310 on the phone and 1,506 on the desktop at 6 s in SwiftShader, 0 with the sky hidden) in a CSS-scale shot of the sky alone, with the sky's canvas not hidden, then clicks the hero's copy button and reads the clipboard. Not yet run against this page; `share-link/scripts/check-home.mjs` drives the same page in Chromium, Firefox and WebKit.
- **Proof for the home page.** `home.html`, `home-phone.png`, `home-desktop.png`. `--before` runs the browser checks with no click, at once on load, after the page tries `fetch("https://example.org/")`, so the sky, copy and policy checks fail.

## Gotchas

- `verify.mjs link-guard --run $ID --endpoint URL` checks an endpoint by hand; exit 0 means it is this run's stand-in.
- With `WYWO_LINK_TEST=1`, the client refuses non-loopback URLs for creation, upload, publishing and deletion.
- The delete token is a credential for the link. Never print it; the drive masks it in everything it writes.
- A link needs the clip; on a machine with no clip the key says so and uploads nothing (not mapped yet).
- The home page needs no built story: the stand-in serves `share-link/server/home.mjs` with the sky, fonts and card from the committed `server/home.gen.mjs`.
- Headless Chromium draws WebGL on the CPU, where the sky runs slower than real time (its clock advances at most 50 ms a frame); `share-link/scripts/capture-home.mjs` measures frame times in Google Chrome on the GPU.
