// The home page: the brand's headline, the command and the privacy promise over the story's own
// sky. Behind the words the story's renderer (story/src/gl.ts) draws a field of stars in depth and
// the eight archetype marks as Star Loom constellations; now and then one comes forward, turns
// front-on and its name fades in under it. Scrolling flies the camera into the sky, where the
// promise is set in full.
//
// The sky's script, the marks, the Instrument Serif faces and the preview card come from
// home.gen.mjs, which scripts/build-home.mjs writes from share-link/home/ and `make check-link`
// keeps current, so every host serves the same page without reading a file or running a bundler.

import { POST_UPLOAD_PROMISE } from "../shared/post.mjs";
import { ARCHETYPE_NAMES, GITHUB_URL, stat } from "./copy.mjs";
import { CARD, CARD_INFO, DISPLAY_FONTS, MARKS, SKY_JS } from "./home.gen.mjs";
import { FONT_FILE, LOOK } from "./look.gen.mjs";
import { cspHash, esc, FAVICON_LINKS, keepBrandWhole, rgb } from "./page.mjs";

export { GITHUB_URL };

export const CARD_PATH = "/a/home-wide.png";
const FONT_CACHE = "public, max-age=31536000, immutable";

const K = LOOK.color;
const SOURCES = "Claude Code, Codex, T3 Code and Pi";

/**
 * The words, as the owner chose them on 3 December. The headline's last line is the brand phrase,
 * set in warm italic. The promise keeps its three facts (SPEC, The privacy promise): it reads only
 * this machine, a link uploads only what the person approves, and the smarter mode asks only their
 * own Claude or Codex.
 */
export const HERO = {
  h1: ["The world your agents built", LOOK.brand.name],
  lede: [`One command reads the history ${SOURCES} keep on your machine.`, "It plays your year back as a one-minute story, scored from your own numbers."],
};
export const DEEP = {
  h2: "We don’t want your prompts.",
  lines: ["It reads only files already on your machine, and nothing leaves it by default.", POST_UPLOAD_PROMISE, "Ask for a full share link and it uploads only what you approve.", "Turn on the smarter mode and it asks only your own Claude or Codex, never a service you don’t already use."],
  close: "Keep your history local.",
};

/** The sky's constellations: the eight archetypes' golden marks in visiting order, named as the command names them. */
export const archetypeMarks = () => MARKS.map(({ id, ...m }) => ({ name: ARCHETYPE_NAMES[id], ...m }));

const fontPath = (file) => `/a/${file}`;
/** A file's bytes, decoded from home.gen.mjs the first time a request needs them and kept. */
const decoded = ({ base64, length }) => {
  let bytes = null;
  return { length, bytes: () => (bytes ??= Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))) };
};
const FACES = Object.values(DISPLAY_FONTS)
  .map((f) => `@font-face{font-family:"Instrument Serif";src:url(${fontPath(f.file)}) format("woff2");font-weight:400;font-style:${f.style};font-display:block}`)
  .join("\n");

export const CSS = `@font-face{font-family:Jost;src:url(/a/${FONT_FILE}) format("woff2");font-weight:100 900;font-display:swap}
${FACES}
:root{--bg:${K.bg};--ink:${K.ink};--dim:${K.dim};--warm:${K.warm};--ink-rgb:${rgb(K.ink)};--warm-rgb:${rgb(K.warm)};--out:cubic-bezier(.23,1,.32,1);color-scheme:dark}
*{box-sizing:border-box}
html{background:var(--bg);color:var(--ink);font-family:Jost,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;font-weight:400;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;scrollbar-color:rgba(var(--ink-rgb),.2) var(--bg)}
body{margin:0;background:var(--bg)}
::selection{background:rgba(var(--warm-rgb),.3);color:var(--ink)}
a{color:inherit;text-decoration:none;transition:color .2s ease}
:focus-visible{outline:1.5px solid var(--warm);outline-offset:6px;border-radius:4px}
.sky{position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden}
.sky canvas{position:absolute;inset:0;width:100%;height:100lvh;display:block}
.sky .name{position:absolute;left:0;top:0;margin:0;white-space:nowrap;font-weight:300;font-size:clamp(15px,1.15vw,19px);letter-spacing:.06em;color:var(--warm);opacity:0;filter:blur(5px);transition:opacity .7s ease,filter .7s ease}
.sky .name.on{opacity:.86;filter:none;transition:opacity 1.2s var(--out),filter 1.2s var(--out)}
.sky [hidden]{display:none}
header{position:fixed;top:0;left:0;right:0;z-index:2;display:flex;justify-content:space-between;align-items:baseline;padding:max(24px,env(safe-area-inset-top)) clamp(20px,3.4vw,48px) 0;font-size:14px;letter-spacing:.04em;pointer-events:none}
header>*{pointer-events:auto}
.mark{color:var(--ink);opacity:.86}
header a.src{color:var(--dim);padding:6px 0}
main{position:relative;z-index:1}
.hero{min-height:100svh;display:grid;place-items:center;padding:96px 20px 88px}
.stack{text-align:center;display:flex;flex-direction:column;align-items:center}
.v{display:flex;flex-direction:column;align-items:center}
h1{margin:0;font-weight:400;text-wrap:balance}
h1 span{display:block}
h1 .end{color:var(--warm)}
h1{font-family:"Instrument Serif",Georgia,serif;font-size:clamp(50px,7.6vw,118px);line-height:.98;letter-spacing:-.012em}
h1 .end{font-style:italic;letter-spacing:-.005em}
.lede{margin:clamp(26px,3.4vh,38px) 0 0;font-size:clamp(16px,1.25vw,18px);font-weight:430;line-height:1.6;color:var(--dim);max-width:34em;text-wrap:balance}
@media (min-width:760px){.lede{max-width:none}.lede span{display:block}}
.lede .nw{display:inline;white-space:nowrap}
.copy{appearance:none;border:0;background:none;margin:clamp(34px,5vh,54px) 0 0;padding:10px 8px;font:inherit;font-weight:300;font-size:clamp(24px,2.5vw,32px);color:var(--warm);cursor:pointer;display:inline-flex;align-items:baseline;gap:.7em;transition:transform .16s var(--out)}
.copy:active{transform:scale(.97)}
.copy code{font:inherit;letter-spacing:.03em;font-variant-ligatures:none;font-feature-settings:"liga" 0,"clig" 0,"calt" 0;text-shadow:0 0 .7em rgba(var(--warm-rgb),.4)}
.copy .hint{font-size:13px;letter-spacing:.08em;color:var(--dim);display:inline-flex;align-items:center;gap:.65em;min-width:5.6em;transition:color .2s ease}
.copy .hint::before{content:"";width:5px;height:5px;border-radius:50%;background:var(--ink);box-shadow:0 0 6px 1px rgba(var(--ink-rgb),.5);transition:background-color .2s ease,box-shadow .2s ease}
.copy.done .hint{color:var(--ink)}
.copy.done .hint::before{background:var(--warm);box-shadow:0 0 9px 3px rgba(var(--warm-rgb),.6)}
.deep{min-height:100svh;display:grid;place-items:center;align-content:center;gap:clamp(64px,10vh,110px);padding:16svh 20px 56px}
.w{display:grid;justify-items:center;text-align:center;max-width:680px}
.w h2{margin:0;font-family:"Instrument Serif",Georgia,serif;font-weight:400;font-style:italic;font-size:clamp(40px,5vw,72px);line-height:1;letter-spacing:-.01em;color:var(--warm);text-wrap:balance}
.w ul{margin:clamp(30px,4.5vh,44px) 0 0;padding:0;list-style:none;display:grid;gap:16px}
.w li{font-size:clamp(17px,1.45vw,20px);font-weight:400;line-height:1.5;color:var(--ink);opacity:.86;text-wrap:balance}
.w .close{margin:clamp(34px,5vh,48px) 0 0;display:flex;flex-wrap:wrap;justify-content:center;align-items:baseline;gap:6px 18px;font-size:clamp(17px,1.45vw,20px);color:var(--dim)}
.w .close .copy{margin:0;font-size:clamp(22px,2vw,26px)}
footer{text-align:center;font-size:13px;letter-spacing:.04em;color:var(--dim)}
footer a{padding:8px 2px}
.offscreen{position:fixed;left:-9999px;opacity:0}
@media (hover:hover) and (pointer:fine){.copy:hover .hint{color:var(--ink)}.copy:hover .hint::before{background:var(--warm);box-shadow:0 0 9px 3px rgba(var(--warm-rgb),.6)}header a.src:hover,footer a:hover{color:var(--ink)}}
@media (prefers-reduced-motion:no-preference){
.v>*,.stack>.copy,header{animation:rise .9s var(--out) backwards}
.v>.lede{animation-delay:.1s}.stack>.copy{animation-delay:.2s}header{animation-delay:.3s}
@keyframes rise{from{opacity:0;transform:translateY(8px);filter:blur(4px)}}
@supports (animation-timeline:view()){.w>*{animation:surface linear backwards;animation-timeline:view();animation-range:entry 0% entry 90%}@keyframes surface{from{opacity:0;filter:blur(6px)}}}
}
@media (prefers-reduced-motion:reduce){.sky .name,.sky .name.on{transition:none}}`;

/** Hyphenated words a narrow screen must not break at the hyphen, kept whole in the face's own hyphen. */
const WHOLE = ["one-minute"];
const keepWhole = (html) => WHOLE.reduce((h, w) => h.replaceAll(w, `<span class="nw">${w}</span>`), html);

function body() {
  const cmd = LOOK.brand.command;
  const copy = (cls = "") => `<button class="copy${cls}" type="button" data-copy="${esc(cmd)}" aria-label="Copy the command ${esc(cmd)}"><code>${esc(cmd)}</code><span class="hint" aria-live="polite">copy</span></button>`;
  const hero = `<div class="v"><h1><span>${esc(HERO.h1[0])}</span> <span class="end">${esc(HERO.h1[1])}</span></h1>
<p class="lede">${HERO.lede.map((l) => `<span>${keepWhole(esc(l))}</span>`).join(" ")}</p></div>`;
  const deep = `<div class="w"><h2>${esc(DEEP.h2)}</h2><ul>${DEEP.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul><p class="close"><span>${esc(DEEP.close)}</span>${copy(" small")}</p></div>`;
  return `<div class="sky" aria-hidden="true"><canvas></canvas><p class="name"></p></div>
<header><span class="mark">${esc(LOOK.brand.name)}</span><a class="src" href="${esc(GITHUB_URL)}">Source on GitHub</a></header>
<main>
<section class="hero">
<div class="stack">
${hero}
${copy()}
</div>
</section>
<section class="deep" aria-label="What it reads">
${deep}
<footer><a href="${esc(GITHUB_URL)}">Source on GitHub</a> · MIT licence</footer>
</section>
</main>`;
}

/** The faces the first screen sets, fetched with the page rather than after its styles are parsed. */
const PRELOADS = [FONT_FILE, DISPLAY_FONTS.regular.file, DISPLAY_FONTS.italic.file]
  .map((f) => `<link rel="preload" href="${fontPath(f)}" as="font" type="font/woff2" crossorigin>`)
  .join("");

export const policy = (scripts, styles, extra) =>
  ["default-src 'none'", `script-src ${scripts.join(" ")}`, `style-src ${styles.join(" ")}`, ...extra, "base-uri 'none'", "form-action 'none'"].join("; ");

/**
 * The home page and the files only it uses, as the handler serves them: `page(origin)` gives the
 * HTML and its policy, `assets` maps each path under /a/ to its length, its bytes (decoded on first
 * use, so a cold start that serves only the page never decodes the card) and its headers.
 */
export async function homeSite() {
  const marks = JSON.stringify(archetypeMarks()).replace(/</g, "\\u003c");
  const csp = policy([await cspHash(SKY_JS)], [await cspHash(CSS)], [
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'none'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ]);
  const assets = new Map([
    [CARD_PATH, { ...decoded(CARD), type: "image/png", cache: "public, max-age=86400" }],
    ...Object.values(DISPLAY_FONTS).map((f) => [fontPath(f.file), { ...decoded(f), type: "font/woff2", cache: FONT_CACHE }]),
  ]);
  const page = (origin) => ({
    html: `${keepBrandWhole(`<!doctype html><html lang="en"><head>${headMeta(origin, CARD_INFO)}${PRELOADS}<style>${CSS}</style></head><body>${body()}`)}<script type="application/json" id="marks">${marks}</script><script>${SKY_JS}</script></body></html>`,
    csp,
  });
  return { assets, page };
}

/** What the preview card shows, from share-link/home/wide.json: its archetype and the two numbers it leads with. */
function cardText(cardInfo) {
  const name = ARCHETYPE_NAMES[cardInfo.archetype] ?? "";
  const numbers = Object.fromEntries(cardInfo.lead.map((l) => [l.key, l.value]));
  const lead = cardInfo.lead.map((l) => stat({ numbers }, l.key)).map((s) => `${s.value} ${s.label}`);
  return `A made-up developer's ${cardInfo.year} constellation, ${name}: ${lead.join("; ")}. ${LOOK.brand.name}, ${LOOK.brand.command}`;
}

const DESCRIPTION = `Your coding agents keep a history on your machine. ${LOOK.brand.command} plays it back as a short story with its own score: what your agents ran while you were away from the keyboard.`;

/** The head's meta tags: title, description, canonical, Open Graph and Twitter card of the sample. */
function headMeta(origin, cardInfo) {
  const url = `${origin}/`;
  const image = `${origin}${CARD_PATH}`;
  const alt = cardText(cardInfo);
  const title = LOOK.brand.name;
  return [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`,
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(DESCRIPTION)}">`,
    `<meta name="theme-color" content="${K.bg}">`,
    `<meta name="referrer" content="no-referrer">`,
    FAVICON_LINKS,
    `<link rel="canonical" href="${esc(url)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${esc(LOOK.brand.name)}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(DESCRIPTION)}">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:image" content="${esc(image)}">`,
    `<meta property="og:image:secure_url" content="${esc(image)}">`,
    `<meta property="og:image:type" content="image/png">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="675">`,
    `<meta property="og:image:alt" content="${esc(alt)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(DESCRIPTION)}">`,
    `<meta name="twitter:image" content="${esc(image)}">`,
    `<meta name="twitter:image:alt" content="${esc(alt)}">`,
  ].join("");
}
