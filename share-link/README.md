# share-link

The home page of `whileyouwereaway.dev` and the links for "while you were away". When the person asks for a link, `wywa` uploads the three cards, the clip, the clip's first frame as a JPEG still and a small SAFE JSON of the numbers on them, and gets back a public page that unfurls in X, Bluesky and LinkedIn, plus a delete token shown once. Posting with a preview card asks first and uploads only the wide card, the 3 numbers in your post, the year and the constellation. If a full share link already exists, posting uses it. Automated checks use the local stand-in.

## Run it

```sh
node scripts/link-media.mjs ~/.cache/agent-wrapped/share-link/synthetic   # synthetic upload files
WYWO_LINK_ENDPOINT=off WYWO_LINK_TEST=1 node --test share-link/test/*.test.mjs
node share-link/hosts/local/server.mjs --port 8787   # the stand-in; storage under ~/.cache/agent-wrapped/share-link/store
node share-link/scripts/check-host.mjs http://127.0.0.1:8787   # manual check of the whole flow
node share-link/scripts/measure-page.mjs             # page weight and first paint in one headless Chrome, closed after
bun share-link/scripts/build-home.mjs                # regenerate server/home.gen.mjs after share-link/home/, story/src or the golden marks change (--check to verify; node ... --check-inputs is the deploy's check)
node share-link/scripts/check-home.mjs http://127.0.0.1:8787/   # the home page in headless Chromium, Firefox and WebKit; screenshots in ~/.cache/agent-wrapped/home-ship
node share-link/scripts/capture-home.mjs http://127.0.0.1:8787/ # stills, an 8 s clip and frame times in Google Chrome on the GPU, in ~/.cache/agent-wrapped/home-sky
bun share-link/scripts/build-look.mjs                # regenerate server/look.gen.mjs after look/, copy/ or share-link/icons/ changes (--check to verify)
```

`scripts/link-media.mjs` makes them from Node and ffmpeg alone: the three cards at their sizes, a wide card at the wrong size, one with an `eXIf` chunk for the rejection tests, a 14 s clip from ffmpeg's test sources, and stills in both clip shapes, one carrying the comment segment ffmpeg writes by default. The tests read them from `SHARE_LINK_SYNTHETIC` (as `make check-link` sets it), or from the folder above.

## For `cli/`

Build and show the confirmation with no network code loaded:

```js
import { snapshotUpload } from "../share-link/client/prepare.mjs";
import { shareFromRecap } from "../share-link/shared/safe-json.mjs";

const share = shareFromRecap(recap);   // leads as the ready post does (headlineOf); or pass { headline: ["aloneMinutes", "peakParallel"] }
const files = { clip, still, wide, story, feed };   // paths: the clip, its first frame as a JPEG, and the 1200 × 675, 1080 × 1920 and 1080 × 1350 PNGs
const snapshot = await snapshotUpload({ files, share });
```

List each file's name and byte count from `snapshot.files` and show `snapshot.share`. The same bytes go to the host after confirmation.

After the yes:

```js
const { createLink, deleteLink, LinkError } = await import("../share-link/client/upload.mjs");
const { url, deleteToken, id, expiresAt } = await createLink({ endpoint, snapshot, onProgress });
await deleteLink({ url, deleteToken });
```

- `client/upload.mjs` is the only file in the product that opens a connection. It imports `shared/`, Node built-ins and nothing else, and runs on Node 18 or later. Package `client/` and `shared/` with the command; `server/` and `hosts/` stay out of the npm package.
- `createLink` checks the five files and the JSON with the same rules as the server. It throws a `LinkError` with `stage: "check"` before connecting if a check fails. A PERSONAL field, an EXIF chunk, a wrong size or an oversize clip never leaves the machine.
- The other stages are `create`, `upload`, `commit` and `delete`. `error.status` holds the HTTP status and `error.details` the server's reasons. If an upload fails after the link was created, the client deletes the partial link before throwing.
- `endpoint` must be `https`, or `http` on localhost. There is no default until the hosted service is deployed.
- `shareFromRecap` uploads only what the page shows: the headline numbers, prompts, agent time when there is any, and the date agent work starts when coverage is partial. The headline is picked as the ready post picks its first line (`headlineOf` in `shared/lead.mjs`, the one rule the story's card and post, the command's post, this page and its unfurl all read; render-native's cards mirror it and `fixtures/lead.json` holds both): time alone and agents at once; with no time alone, agents at once and agent time; with neither, prompts and agent time; with no agent records, prompts alone. Agent time goes as minutes and reads as the story writes it, minutes under an hour and whole hours above, so a 45-minute recap never shows "1 hours" or "0 hours". A recap with an archetype id outside the nine in `schema/recap.ts` is refused, because the page could not name it (`fixtures/edge/unknown-archetype.json`).
- The command prints the delete command once, in `beforeCommit`, and keeps no copy of the token. After the host confirms publication, the command prints the link and explains that social sites can keep their own copy of the wide card.

## What the server accepts and keeps

| Route | Does |
|---|---|
| `POST /api/links` | Takes `{ kind?, share, files: [{ slot, bytes, sha256 }] }`. Use `kind: "card"` for a wide PNG and the post's headline numbers. Checks the document and manifest, returns the id, the delete token, one upload URL per file and a commit URL |
| `PUT /api/links/:id/:slot` | One file with the upload token; refused unless type, size, SHA-256 and bytes all check |
| `POST /api/links/:id/commit` | Publishes once the required files are in. For full links, the still must match the clip's size. Files uploaded directly to storage are checked here |
| `DELETE /api/links/:id` | With the delete token; removes the record and its files |
| `GET /:id`, `/:id/{clip.mp4,still.jpg,wide.png,story.png,feed.png}`, `/:id/share.json` | The page, the files with byte ranges, and the public record |

- **The SAFE JSON** is an allow-list in `shared/safe-json.mjs`. It holds whole numbers from a fixed list of 19, an archetype id from the nine, the one or two numbers to show large, the year and one optional date. There is no free text anywhere. A field named like PERSONAL data (`projects`, `projectLabel`, `label`, `title` and others) is refused by name, any other unknown field as "not a SAFE field". The server stores a canonical copy in fixed key order, at most 1 KB.
- **Cards** must be PNGs of exactly 1200 × 675, 1080 × 1920 and 1080 × 1350, at most 5 MB each. Only image chunks are allowed (`IHDR PLTE IDAT IEND tRNS gAMA cHRM sRGB iCCP pHYs sBIT bKGD`), so `tEXt`, `zTXt`, `iTXt` and `eXIf` are refused, as is any byte after `IEND`.
- **The clip** must be an MP4 of at most 19,000,000 bytes and 10 to 16 seconds. It needs one H.264 track at 1080 × 1350 or 1008 × 1792 and can carry one audio track. The box tree is an allow-list. `udta` may hold only an encoder tag (`©too`), so location (`©xyz`), titles, XMP `uuid` boxes and top-level `meta` are refused, as is any byte after the last box.
- **Ids** are 96 random bits, delete and upload tokens 256 bits. The server keeps only SHA-256 hashes of the tokens.
- **The still** is the clip's first frame, which `wywa` renders with `wywo-render frame --at 0` in the uploaded clip's shape (project names hidden, as in every share file) and encodes as a baseline JPEG (`cli/lib/jpeg.js`, quality 90): about 100 KB for the sample year. It must be a JPEG of the clip's own size, at most 500,000 bytes, holding one plain JFIF header (no thumbnail, no extra bytes), tables, a frame header and restart interval of their own exact lengths, and the scan only, so `APP1` (EXIF, XMP), `APP2` (ICC), any other `APPn`, a second `APP0`, a `COM` comment and any byte after the end marker are refused.
- **Stored per link:** `meta.json` (the canonical share, file sizes, hashes and dimensions, created and expiry times, the delete-token hash) and the five files. Links made before the still have four, and their page falls back to the clip's own first frame. There is no address, user agent or cookie, and the server never logs.
- **Expiry:** an upload left uncommitted closes after 15 minutes. A link expires after 365 days (`LINK_TTL_DAYS`). `sweep()` removes both, run daily by each host's cron.
- **Rate limits:** the stand-in allows 5 creates, 40 uploads and 20 deletes per 10 minutes for each address, counted under a salted hash held in memory. Cloudflare uses three `[[ratelimits]]` bindings (3, 20 and 10 a minute; the only windows are 10 or 60 s). Vercel uses a WAF rule plus the same in-memory limiter per instance. Every host also has a daily cap (`DAILY_LINK_CAP`, 50,000) after which creates answer 503 and the files stay on the person's machine.

## The home page

`/` is "The world your agents built / while you were away" over the story's own sky, then the command with a copy button that says "copied", and below the first screen the privacy promise under "We don't want your prompts." and `npx wywa` again. The words are `HERO` and `DEEP` in `server/home.mjs`; `docs/SPEC.md` (The privacy promise) records that the home page words the promise its own way.

The sky is `home/sky/sky.ts`: a field of 22,000 stars in depth and the eight archetypes' golden marks (`render-native/tests/marks/golden.json`) as Star Loom constellations, projected on the CPU and drawn by the story's `Renderer` (`story/src/gl.ts`) with its point shader, glow, exposure, bloom and vignette, at a density of at most 2. Every 24 s one comes forward, turns front-on and its name fades in under it; the first visit carries the page's one lift in exposure and bloom. The camera drifts, follows the pointer on a spring and flies forward as the page scrolls. A hidden tab draws nothing, and the sky is `aria-hidden`. Reduced motion draws one still frame with The Conductor named, as for the top of the page, and draws it again only when the layout changes, so scrolling never changes it. Stars dim where the words sit. Its clock advances at most 50 ms a frame, so where a browser draws fewer than 20 frames a second the sky slows down rather than jumps. Without WebGL, or once the story's renderer gives up after a fourth lost context in 30 s (it swaps in a fresh canvas for the first three, so the sky hears its give-up event on the `.sky` element), the loop stops, the canvas and the name are hidden and the words stand on the plain ground.

| Route | Serves |
|---|---|
| `/` | `server/home.mjs`'s page with the Open Graph and Twitter tags. Indexable, unlike link pages |
| `/a/instrument-serif-<hash>.woff2`, `/a/instrument-serif-italic-<hash>.woff2` | The headline's faces, Instrument Serif regular and italic (`home/fonts`, SIL Open Font License, its text in `home/fonts/InstrumentSerif-OFL.txt`), as `font/woff2` with `max-age=31536000, immutable`; the name carries the first 10 hex digits of the file's SHA-256. Jost is served beside them as on link pages |
| `/a/home-wide.png` | `home/wide.png`, the sample's native wide card from `wywo-render cards` (rendered at a11b186), the preview a link to the home page unfurls with. `home/wide.json` says what it shows; a test fails when `fixtures/recap.sample.json` would end its story on another name or other numbers |

The head preloads the three faces the first screen sets. The headline's face uses `font-display: block`, so it never flashes in Georgia; Jost uses `swap`. The page's policy is `default-src 'none'; script-src 'sha256-…'; style-src 'sha256-…'; img-src 'self'; font-src 'self'; connect-src 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'; base-uri 'none'; form-action 'none'`: one inline script and one inline style by hash, the marks as a JSON data block, no `unsafe-inline`, no `data:` and no style attributes.

**Generated files.** No host reads a file or runs a bundler: `scripts/build-home.mjs` bundles `home/sky/main.ts` with `story/src/gl.ts` (bun, minified, 26 KB) and writes it, the marks, both faces and the card to `server/home.gen.mjs`, which is committed. Its header holds one SHA-256 over every file under the roots in `scripts/home-inputs.mjs` (all of `home/` and `story/src/`, the bundler settings beside them in `story/`, `share-link/` and the repo's top, the generator and `shared/`, the marks and the look; 58 files today) and one over the rest of the file. The set is found from those roots each time, never read from the file being checked, and the bun build fails if the bundle reads a file outside them. Two checks read it, both taking line endings as LF, and `server/.gitattributes` keeps both generated modules LF on checkout:

- `make check-link` runs `bun share-link/scripts/build-home.mjs --check`, which rebuilds and compares the whole file, so CI (bun 1.4.4, pinned) catches any change, including one in how bun minifies.
- Wrangler's build command and `hosts/vercel/build.sh` run `node share-link/scripts/build-home.mjs --check-inputs` and `node share-link/scripts/build-look.mjs --check` with node alone. The first finds and rehashes the input files and the body, so a deploy refuses a file older than any of them (a source, a new file under `story/src/`, a `tsconfig`) or edited by hand, whatever bun the machine has, or none. `test/home.test.mjs` runs it on a scratch copy with each of those edits, and with a header whose digest was recomputed without the changed file.

The pre-push gate runs `check-link` for a change to `story/src/` or the golden marks. The card and the faces are kept as base64 and decoded the first time a request needs them, so a cold start that serves only the page does not decode the card: in Node, importing the page and building it took 8 to 9 ms, and the card's first decode 21 to 23 ms more.

Measured 4 December, served by the Worker under `wrangler dev --local` (wrangler 4.142.0): the page is 41,940 bytes (16,337 gzipped) with the 28,874-byte sky script inline, and the first screen loads 5 requests, 76 KB on the wire with gzip: the page, Jost 26,576, Instrument Serif 15,040 and 15,684, `/favicon-32.png` 2,479 (the Worker also serves `/favicon.ico` 8,180, `/favicon-16.png` 850 and `/apple-touch-icon.png` 38,377 from `share-link/icons/` through `server/look.gen.mjs`, and 301-redirects `/favicon.svg` to `/favicon-32.png`). The Worker bundles to 916 KB (647 KB gzipped), 509 KB of it the card. `scripts/check-home.mjs` passed every check at 1440 × 900 and 390 × 844 in headless Chromium 159 (WebGL on SwiftShader), WebKit 27.2 and Firefox 155 (Playwright 1.63), those two drawing on an Apple GPU, all against the same Worker: the headline in Instrument Serif, lit frames that move, The Conductor named under its constellation (Firefox moves the name with a string transform, Chromium and WebKit through Typed OM), every line of text at a contrast of 7.7 or more against the 95th-percentile sky behind it, "one-minute" kept whole on the phone, no horizontal scroll, no frame drawn in a hidden tab, a still sky under reduced motion that a scroll leaves exactly as it was, after four forced context losses no frame drawn and no lit pixel left in the sky, and with WebGL switched off (Chromium and Firefox) the words on the plain ground, with no policy violation, page error or request off the Worker. Playwright's WebKit appends `<style>body {}</style>` for one layout while it takes a screenshot, which the policy refuses. The script adds `'report-sample'` to the page's `style-src` on the way in, which changes only what a report says, and in WebKit excuses at most one violation per shot, the one whose sample is `body {}`, with no more console lines than that. It never follows a redirect for the browser, so a hop to another host is reported. A guard run in every browser proves a page's own style refused during a shot, a second `body {}` in one shot and a loopback redirect to a second port are all still reported. The reduced-motion checks compare screenshots byte for byte and scroll to the foot of the page first. Run against the code before these fixes, the give-up check found 90 frames drawn after the fourth loss with the canvas still showing, and the reduced-motion check found a scroll redrawing the still sky. In Google Chrome on the GPU (`scripts/capture-home.mjs --only timing`, 1440 × 900 at density 2, 20 s with the pointer moving) the frame interval held at a median and 95th percentile of 16.7 ms with none over 20 ms, and the sky's own work per frame was 1.6 ms median, 4.7 ms at the 95th percentile, at a one-minute load of 11.

## The link page

`server/page.mjs` renders it from `look/constellation.json` (colours, point colours and sizes, the glow profile, Jost and its weights) through `server/look.gen.mjs`. The sky is an SVG of warm points for prompts and cool points for agent hours, brighter where the agents worked alone, seeded by the link id. The page shows the constellation name, the two big numbers, every other uploaded number, the coverage note, `npx wywa` with a copy button in the header and again below the numbers, quiet links to `/` ("What is this?", `HOME_LINK` in `server/copy.mjs`) and `GITHUB_URL`, the clip with its first frame (the sky with the hours) as its poster rather than a card, the three cards with save links, an "Exactly what was uploaded" panel listing the files with sizes and SHA-256 and the JSON verbatim, and one line reminding the link's maker they can delete it with the command `wywa` printed. The footer links to `#uploaded`, `/` and `GITHUB_URL`.

The page loads nothing from another origin. Its content security policy is `default-src 'none'`, with hashes for its one style block and its one script, which copies the command and gives the cards their images once the page has loaded, after 2.5 s even if the clip's first frame stalls, or as soon as a card scrolls into view. Until then the cards are boxes of the page's ground, so on a slow connection the clip's first frame and the clip are not sharing it with 2.56 MB of cards, which a phone's browser fetches even below the fold on a slow network. Without scripts the cards load at once from a `<noscript>` copy. Measured 3 December against two local Workers (`wrangler dev --local` in a sandbox allowing only loopback), headless Chrome as a phone at 390 × 844 on DevTools' Slow 4G (1.44 Mbit/s, 562.5 ms) with 4× CPU, five runs each, alternating: the clip's first frame arrived at 1,844 ms (1,834 to 1,850) against 3,263 ms (3,260 to 3,287); tapped at first paint, the clip's first frame came 1,797 ms after the tap (1,753 to 1,808) against 4,047 ms (4,026 to 4,079); the last card finished at 23.1 to 24.3 s against 22.3 to 22.7 s. It sets no cookie, has `noindex` for search engines and lets every crawler read it. Archetype names come from `copy/archetypes.json`, the file every surface reads, through `server/look.gen.mjs`. The page shows the name but not the tagline, which speaks to the person themselves ("You kept…") and would misread to someone viewing their link.

## Checks, measured 24 November 2026

An Apple M6 Mac, shared, at a one-minute load between 30 and 150.

| Check | Result |
|---|---|
| Test suite, Node 22.23.4, 24.22.1 and 26.12.1 | 27 of 27 pass on each, 3.1 to 4.7 s |
| End to end on the stand-in: upload through the client, view, every file back byte for byte, a 206 range, `share.json`, delete, then 404 for the page, the files and the record, and nothing left on disk | pass, for uploads through the server and for direct-to-storage uploads |
| Nothing kept about visitors | the stand-in printed its start line and nothing during a full upload, view and delete; the JSON it wrote holds no address or user agent; no response set a cookie |
| Oversize | a 9,000,000-byte clip declared at create: 413; a body larger than declared: 413; a create body over 8 KB: 413; an 8 MiB + 1 clip is refused on the machine with no connection |
| Wrong types | `image/jpeg` for a card or `application/octet-stream` for the clip: 415; a PNG as the clip: 422 "not an MP4"; the sips card with `eXIf`: 422; a 1200 × 630 card: 422 |
| PERSONAL fields | `projects` and `title`: 422 naming the field; a non-number in `numbers` or an unknown archetype: 422; the client refuses `projects` and `numbers.projectLabel` with no connection |
| Bad delete token | none, malformed, all-`A`, another link's token, or `Basic`: 403, and both links still load |
| Upload token and window | wrong token 403, tampered bytes 422, a second upload of a slot 409, commit before all files 409, upload after 15 minutes 410, a pending link 404, an expired link 404 |
| Rate limit and cap | the 6th create in 10 minutes: 429 with `retry-after`; with a cap of 1, the 2nd create: 503 |
| Unfurl, read as Twitterbot, facebookexternalhit, LinkedInBot, Bluesky Cardyb, Slackbot and Discordbot would | all six get the same page; `og:title`, `og:description`, `og:url`, `og:image` (absolute, 1200 × 675 PNG under 5 MB), `og:image:width/height/type/alt`, `twitter:card` `summary_large_image` and `twitter:image` all present; the head is under 16 KB; a deleted link unfurls to a page with no image |
| `scripts/check-host.mjs` on the stand-in | 13 of 13; upload of 3,656,686 bytes in 197 ms over loopback; create number 6 refused |
| The Worker under workerd (`wrangler dev --local`, wrangler 4.92.0, R2 simulated on disk, metrics off) | 13 of 13, twice; upload in 183 ms at load 30 and 1,283 ms at load 152; create number 4 refused by the rate-limit binding; the cron sweep answered 200. On first start, wrangler fetches Cloudflare's sample `request.cf` object, which describes this machine's location, into `hosts/cloudflare/.wrangler/`; that folder is ignored and must never be committed |
| Host adapters against fakes of R2 and `@vercel/blob` | full flow on both; R2 listing paged two at a time; the sweep removed the stale pending link and kept the live one; on the Blob path, a PNG with trailing bytes that reached storage was refused at commit with nothing left behind, and a 9 MB presigned PUT got 413 |
| Bundles | the Worker 90.8 KB, the Vercel function 92.1 KB |

Page weight and first paint, three runs each, one headless Chrome 158 at a time. "Phone" is 390 × 844 at 3×, throttled to 1.6 Mbit/s down, 150 ms latency and 4× slower CPU. "Desktop" is 1440 × 900 at 2×, unthrottled.

| | Phone | Desktop |
|---|---|---|
| HTML | 41.9 KB, 9.7 KB gzipped | same |
| The page's own bytes on the wire (HTML, Jost, favicon) | 37.8 KB | 37.8 KB |
| Everything on the wire at load | 769 KB in 5 requests (adds the wide card and the story card as poster) | 1,064 KB in 6 requests (adds all three cards) |
| HTML received | 200 to 210 ms | 3 to 65 ms |
| First contentful paint, median (range) | 800 ms (480 to 1,308) | 456 ms (136 to 704) |
| CSP violations, cookies, requests off the stand-in | 0, 0, 0 | 0, 0, 0 |

With the document served from memory, first paint was 100 to 280 ms with or without the sky, the font preload or the poster, so the spread above comes from the shared machine, not the page.

Since 30 November the clip's poster is the still, the clip's own first frame as a JPEG, with `preload="none"`, so no card appears twice and nothing of the clip loads before play. A link made before then has no still: its clip keeps `preload="metadata"` and the `#t=0.001` source, so the browser fetches enough of the clip to show its first frame. The tables above were measured with the story card as the poster, which cost 836 KB (feed) or 1.18 MB (story) at load.

Measured on 30 November at a load of 12 to 56, Playwright 1.65.1, with the same synthetic year's 5,517,427-byte 1080 × 1350 clip (its `moov` follows `mdat`) and its 94,383-byte still, read at load and 8 s after. "Before" is the page with no poster and `preload="metadata"`; "after" is the page with the still:

| | Before: clip bytes before play | After: still | After: clip bytes before play |
|---|---|---|---|
| Chrome, phone profile above | 1.71 MB | 1 request, 94,383 bytes | 0 |
| Chrome, desktop | 2.08 MB | 1 request, 94,383 bytes | 0 |
| Playwright's WebKit 2370 on macOS | the whole clip, 5.52 MB | 1 request, 94,383 bytes | 0 |
| Chromium headless shell 1255 | 1.67 to 1.97 MB | 1 request, 94,383 bytes | 0 |

In every case the frame showed at load. Not checked: Safari on iOS. The poster is an ordinary image, so it does not depend on the browser fetching video.

## Hosting: the candidates

Cloudflare was chosen on 24 November (`docs/SPEC.md`). Both adapters are written, and were run here only against fakes and, for Cloudflare, the local Workers runtime.

### Launch traffic assumed

From launch research: the best December 2025 tool peaked at 1,157 npm downloads a day and the eight tools together at 1,295. Two cases:

- **Expected month:** 10,000 runs, 2,000 links, 25 views each, so 50,000 views.
- **Busy month:** 20,000 links, 1,000,000 views.

Per link, 3.66 MB stored (the synthetic set; up to about 20.5 MB with a 19 MB clip), about 11 writes and 4 uploads. Per view, 0.77 MB measured without the clip, plus 2.63 MB for the 30% assumed to play it, so 1.56 MB and about 7 requests. That gives 78 GB and 364,000 requests in the expected month, and 1.56 TB and 7 million requests in the busy one.

### Cost, limits and logs

| | Cloudflare Workers + R2 | Vercel Functions + Blob |
|---|---|---|
| Plan needed | Workers Paid, $5 a month. The Free plan allows 10 ms of CPU per request, likely too little to hash a 19 MB clip (not measured), and 100,000 requests a day | Pro, $20 a month. Hobby is for "personal or non-commercial use" only and includes 1 GB of Blob storage, 10 GB of Blob transfer and 2,000 Blob writes a month, which the expected month exceeds |
| Expected month | about $5: inside 10 M requests, 30 M CPU-ms, 10 GB-months of R2, 1 M R2 writes and 10 M reads; egress is free | about $25: $20 plus about $4.70 of Fast Origin Transfer (78 GB at $0.06) and cents of Blob storage and operations |
| Busy month | about $5.50 to $6: 40 GB-months of R2 is $0.45 over the free 10, and reads stay near the free 10 M | about $205: 0.56 TB of Fast Data Transfer over the included 1 TB at $0.15, 1.56 TB of Fast Origin Transfer at $0.06, and 7 M invocations at $0.60 per million. Serving files straight from a public Blob store would cut most of this, at the cost of public storage URLs |
| Upload path | through the Worker; request bodies up to 100 MB on every zone plan, so every byte is checked before R2 stores it | straight to a private Blob store by presigned PUT, because functions take 4.5 MB request bodies; Blob enforces type and size, and the handler checks the bytes at commit and deletes the link if they fail |
| Rate limiting | `[[ratelimits]]` bindings, 10 or 60 s windows, approximate and counted per Cloudflare location | one WAF rate-limit rule on Hobby, 40 on Pro, keyed by IP or JA4; $0.50 per million allowed requests on Pro |
| Expiry and sweep | R2 lifecycle rule for `links/` plus a daily cron | daily Vercel cron calling `/api/sweep` with `CRON_SECRET`; at many thousands of links, move expiry to Blob `ttlDays` |
| What the host keeps that we cannot turn off | As the reverse proxy, Cloudflare processes every visitor's IP ("Log Data" in its privacy policy) and keeps it "consistent with the business purposes" it lists, with no number given. Workers Logs is on by default for new Workers; `wrangler.toml` turns it and invocation logs off | Runtime logs record, for every request, method, path (which contains the link id), status, host, user agent and region. They are kept 1 hour on Hobby and 1 day on Pro, and the docs show no way to turn them off. Vercel's privacy notice says it collects visitors' city and country from their IP |
| Tested here | adapter against a fake R2; the Worker itself under workerd with simulated R2 and rate limits, 13 of 13 | adapter against a fake `@vercel/blob` and a fake CDN that enforces presigned limits; the function bundles; never run on Vercel |

Sources, read 24 November 2026: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [R2 pricing](https://developers.cloudflare.com/r2/pricing/), [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/), [rate-limit binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), [Cloudflare privacy policy](https://www.cloudflare.com/privacypolicy/), [Vercel Functions limits](https://vercel.com/docs/functions/limitations), [Vercel pricing](https://vercel.com/pricing), [Blob pricing](https://vercel.com/docs/vercel-blob/usage-and-pricing), [Blob signed URLs](https://vercel.com/docs/vercel-blob/vercel-signed-urls), [Blob SDK](https://vercel.com/docs/vercel-blob/using-blob-sdk), [runtime logs](https://vercel.com/docs/logs/runtime), [WAF rate limiting](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting), [Vercel terms §4](https://vercel.com/legal/terms), [Vercel privacy notice](https://vercel.com/legal/privacy-notice).

### Recommendation

Cloudflare Workers with R2, on the $5 Workers Paid plan. The page is mostly media and R2 egress is free, so a busy month costs about $6 against about $205 on Vercel. The Worker checks every byte before anything is stored, while Vercel's 4.5 MB body limit forces the files into storage first. It is the only candidate where the host's per-request logs can be turned off, and the only one run here in its real runtime. What it does not remove: Cloudflare still processes visitors' addresses as the proxy, and its rate limits are approximate per location, so the daily cap is the hard backstop.

The main site is `https://whileyouwereaway.dev`. Cloudflare redirect rules for `wywa.dev` and `wywo.app` are configured outside this repo. The Worker redirects pages and assets on `whileyouwereout.dev` to the main site with the path and query intact. API requests to the old host use the same Worker and R2 bucket as the main site. New share URLs use the main site.

## Deploying

Deployed on 2 December 2026: Cloudflare Workers Paid, R2 bucket `wywo-share-links` with a 366-day rule on `links/`, the Worker on `whileyouwereout.dev` as a custom domain. `check-host.mjs https://whileyouwereout.dev` passed every step that day. `compatibility_date` stays 2026-05-01 so the local workerd checks keep running.

**Cloudflare**

1. On a Cloudflare account with Workers Paid, add the domain as a zone.
2. `wrangler r2 bucket create wywo-share-links`, then add a lifecycle rule that deletes `links/` objects after 366 days.
3. Build needs node on the deploying machine, not bun: wrangler runs `scripts/build-look.mjs --check` and `scripts/build-home.mjs --check-inputs` before it bundles and stops when a generated module is older than its sources. In `hosts/cloudflare/wrangler.toml`, keep `PUBLIC_ORIGIN` on the main site and register both custom domains in `routes`. Run `wrangler secret put LIMIT_SALT` with 32 random bytes, and optionally set `ADMIN_TOKEN_SHA256`, the SHA-256 hex of a token that can delete any link for abuse reports.
4. Set `compatibility_date` to the deploy date. It is pinned to 2026-05-01 because the local workerd supports dates up to 2026-05-22.
5. `cd share-link/hosts/cloudflare && wrangler deploy`.
6. Run `node share-link/scripts/check-host.mjs https://<domain>` by hand. It runs the flow, deletes its own link and leaves its refused pending uploads for the sweep.

**Vercel**

1. On Pro, create a project from `share-link/hosts/vercel` with no framework, and connect a private Blob store, which sets `BLOB_READ_WRITE_TOKEN`.
2. Set `LIMIT_SALT`, `CRON_SECRET` and optionally `ADMIN_TOKEN_SHA256`. Set `PUBLIC_ORIGIN` to override the request origin.
3. Add one WAF rate-limit rule: `POST /api/links`, keyed by IP, 5 per 10 minutes, answering 429.
4. `sh build.sh && vercel deploy --prod` from `share-link/hosts/vercel`. `@vercel/blob` 2.9.0 installs from `package.json`; check that it exports `issueSignedToken` and `presignUrl`.
5. Add the domain, then run `check-host.mjs` against it.

## For other parts

- `render-native/`: the wide card must be exactly 1200 × 675. X crops large-image cards to 2:1 from the centre, so keep text out of the top and bottom 38 px. PNGs must carry no text or EXIF chunks. The clip must meet the MP4 rules above; the prototype's clip is 11.52 s, inside the 10 to 16 s window.
- `story/`: when the final archetype names and taglines land, update `ARCHETYPE_NAMES` in `server/copy.mjs`.
