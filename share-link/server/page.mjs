// The public page for one link, plus the home and gone pages. Static HTML: the
// sky is an SVG drawn from the link's numbers and id, the clip is a plain
// <video>, and the only script copies the command and gives the cards their
// images once the page has loaded (or after 2.5 s, or when one scrolls into
// view), so on a slow connection the clip's first frame comes before them. Nothing loads from another
// origin.

import { postHeadline, POST_UPLOAD_PROMISE } from "../shared/post.mjs";
import { publicRecord } from "./record.mjs";
import { ARCHETYPE_NAMES, GITHUB_URL, HOME_LINK, SLOT_CAPTIONS, shortDate, stat, UPLOADED_NAMES } from "./copy.mjs";
import { ARCHETYPES, FONT_FILE, LOOK } from "./look.gen.mjs";
import { FILE_SLOTS } from "../shared/safe-json.mjs";

export const ROBOTS_TXT = "User-agent: *\nAllow: /\n";

export const FAVICON_LINKS = [
  `<link rel="icon" href="/favicon.ico" sizes="48x48">`,
  `<link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32">`,
  `<link rel="icon" href="/favicon-16.png" type="image/png" sizes="16x16">`,
  `<link rel="apple-touch-icon" href="/apple-touch-icon.png" sizes="180x180">`,
].join("");

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const C = LOOK.color;
export const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(",");

const CSS = `@font-face{font-family:Jost;src:url(/a/${FONT_FILE}) format("woff2");font-weight:100 900;font-display:swap}
:root{--bg:${C.bg};--ink:${C.ink};--dim:${C.dim};--warm:${C.warm};--cool:${C.cool};--red:${C.red};color-scheme:dark}
*{box-sizing:border-box}
html{background:var(--bg);color:var(--ink);font-family:Jost,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;font-weight:400;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;background:radial-gradient(ellipse 120% 70% at 50% 46%,rgba(${rgb(C.cool)},.075),transparent 70%),var(--bg)}
a{color:inherit;text-decoration-color:rgba(${rgb(C.ink)},.35);text-underline-offset:3px}
a:hover{text-decoration-color:currentColor}
a:focus-visible{outline:2px solid var(--warm);outline-offset:4px;border-radius:4px}
.sky{position:fixed;inset:0;width:100%;height:100%;z-index:0;pointer-events:none}
main{position:relative;z-index:1;max-width:1180px;margin:0 auto;padding:clamp(20px,4vw,44px) clamp(16px,4vw,48px) 40px}
.brand{display:flex;justify-content:space-between;align-items:center;gap:16px;font-size:16px;letter-spacing:${LOOK.type.tracking.label}em;color:var(--dim)}
.brand .home{font-weight:400;color:var(--ink);letter-spacing:${LOOK.type.tracking.brand}em;text-decoration:none}
.brand .home:hover{text-decoration:underline;text-decoration-color:rgba(${rgb(C.ink)},.45)}
.hero{display:grid;grid-template-columns:minmax(0,380px) minmax(0,1fr);grid-template-areas:"clip facts";gap:clamp(28px,6vw,96px);align-items:center;margin-top:clamp(24px,3.6vw,48px)}
.facts{grid-area:facts}
.clip{grid-area:clip;margin:0;border-radius:26px;overflow:hidden;container-type:inline-size;background:#0b0d13;box-shadow:0 0 0 1px rgba(${rgb(C.ink)},.07),0 40px 120px -30px rgba(${rgb(C.cool)},.4),0 0 90px -24px rgba(${rgb(C.warm)},.2)}
.clip video{display:block;width:100%;height:calc(100cqw * 16 / 9 + 68px);object-fit:contain;object-position:top;background:#0b0d13}
.clip--feed video{height:calc(100cqw * 5 / 4 + 68px)}
.eyebrow{margin:0 0 12px;color:var(--dim);font-size:18px;letter-spacing:${LOOK.type.tracking.label}em}
h1{margin:0;font-weight:${LOOK.type.weight.hero};font-size:clamp(48px,6.4vw,92px);line-height:.98;letter-spacing:-.01em;text-shadow:0 0 42px rgba(${rgb(C.warm)},.28)}
.big{margin:clamp(24px,3.2vw,44px) 0 0;display:grid;gap:clamp(16px,2vw,24px)}
.big div{display:flex;flex-direction:column}
.big dd{order:-1;margin:0;font-weight:${LOOK.type.weight.number};font-size:clamp(64px,8vw,116px);line-height:.92;font-variant-numeric:tabular-nums;letter-spacing:-.015em}
.big dt{margin-top:6px;font-size:clamp(17px,1.7vw,22px);color:var(--dim);max-width:28ch}
.warm{color:var(--warm);text-shadow:0 0 38px rgba(${rgb(C.warm)},.45)}
.cool{color:var(--cool);text-shadow:0 0 38px rgba(${rgb(C.cool)},.5)}
.red{color:var(--red);text-shadow:0 0 38px rgba(${rgb(C.red)},.45)}
.ink{color:var(--ink)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.more{margin:26px 0 0;padding:0;list-style:none;display:flex;flex-wrap:wrap;gap:6px 22px;color:var(--dim);font-size:17px}
.more b{font-weight:400;color:var(--ink)}
.note{margin:14px 0 0;color:var(--dim);font-size:15px;opacity:.8}
.cta{margin-top:clamp(28px,4vw,48px)}
.cta p{margin:0 0 14px;font-size:19px}
.cta .also{margin:16px 0 0;font-size:15px;color:var(--dim)}
.cmd{appearance:none;display:inline-flex;align-items:center;gap:20px;padding:14px 18px 16px 28px;border-radius:999px;border:1px solid rgba(${rgb(C.warm)},.38);background:radial-gradient(130% 160% at 25% 0%,rgba(${rgb(C.warm)},.17),rgba(${rgb(C.warm)},.03) 62%);color:var(--warm);font:inherit;font-size:clamp(32px,3.8vw,46px);font-weight:400;letter-spacing:${LOOK.type.tracking.brand}em;cursor:pointer;box-shadow:0 0 70px -14px rgba(${rgb(C.warm)},.4);text-shadow:0 0 24px rgba(${rgb(C.warm)},.5)}
.cmd code{font:inherit;white-space:nowrap;font-variant-ligatures:none;font-feature-settings:"liga" 0,"clig" 0,"calt" 0,"dlig" 0}
.cmd .hint{display:inline-flex;align-items:center;gap:9px;min-width:4.7em;font-size:15px;letter-spacing:.04em;color:var(--ink);text-shadow:none;text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:6px;text-decoration-color:rgba(${rgb(C.ink)},.28)}
.cmd .hint::before{content:"";flex:none;width:5px;height:5px;border-radius:50%;background:var(--ink);box-shadow:0 0 6px 1px rgba(${rgb(C.ink)},.5);transition:background-color .16s ease,box-shadow .16s ease}
.cmd:hover .hint{text-decoration-color:var(--warm)}
.cmd:hover .hint::before,.cmd.done .hint::before{background:var(--warm);box-shadow:0 0 8px 2px rgba(${rgb(C.warm)},.6)}
.cmd:hover{border-color:rgba(${rgb(C.warm)},.6)}
.cmd:focus-visible{outline:2px solid var(--warm);outline-offset:5px}
.cmd.small{gap:12px;padding:6px 8px 7px 18px;font-size:20px;box-shadow:0 0 34px -10px rgba(${rgb(C.warm)},.45)}
.cmd.small .hint{font-size:13px;gap:7px}
.cards{margin-top:clamp(64px,9vw,120px)}
h2{font-weight:400;font-size:21px;letter-spacing:${LOOK.type.tracking.label}em;margin:0 0 22px;color:var(--dim)}
.grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:clamp(16px,2.2vw,28px);align-items:start}
.grid figure{margin:0}
.grid .wide{grid-column:1/-1}
.grid .story{grid-column:span 5}
.grid .feed{grid-column:span 7}
.grid img{display:block;width:100%;height:auto;border-radius:18px;background:#0b0d13;box-shadow:0 0 0 1px rgba(${rgb(C.ink)},.06),0 34px 90px -34px rgba(${rgb(C.cool)},.38)}
.grid img:not([src]){color:transparent}
@media (max-width:480px){.brand{flex-wrap:wrap;row-gap:10px}.brand .home{white-space:nowrap}}
@media (scripting:none){.grid img[data-src]{display:none}}
figcaption{display:flex;justify-content:space-between;gap:12px;margin-top:10px;font-size:15px;color:var(--dim)}
.uploaded{margin-top:64px;padding-top:22px;border-top:1px solid rgba(${rgb(C.ink)},.1)}
.uploaded summary{cursor:pointer;font-size:18px;width:max-content;max-width:100%}
.uploaded p{color:var(--dim);font-size:16px;line-height:1.55;max-width:70ch}
.files{margin:18px 0;border-collapse:collapse;font-size:15px;width:100%;max-width:760px}
.files th,.files td{padding:8px 16px 8px 0;text-align:left;font-weight:400;border-bottom:1px solid rgba(${rgb(C.ink)},.07);vertical-align:top}
.files th{color:var(--dim)}
.files td:last-child{word-break:break-all;color:var(--dim);font-size:13px}
pre{margin:0;max-width:760px;font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--dim);background:rgba(${rgb(C.ink)},.035);padding:16px 18px;border-radius:14px;overflow-x:auto}
.maker{margin:18px 0 0;color:var(--dim);font-size:15px}
footer{margin-top:40px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px 28px;color:var(--dim);font-size:15px}
.lone{min-height:72vh;display:flex;flex-direction:column;justify-content:center;max-width:720px}
.card-post{max-width:760px;margin:clamp(24px,4vw,48px) auto 0}
.card-post img{display:block;width:100%;height:auto;border-radius:18px}
.card-post h1{margin-top:24px;font-size:clamp(26px,4vw,44px);line-height:1.12}
.lone p{color:var(--dim);font-size:19px;line-height:1.55}
@media (max-width:860px){.hero{grid-template-columns:1fr;grid-template-areas:"facts" "clip"}.clip{width:100%;max-width:420px;justify-self:center}.grid .story,.grid .feed{grid-column:1/-1}.grid .story img{max-width:420px;margin:0 auto}}
@media (prefers-reduced-motion:no-preference){.t1{animation:tw 3.4s ease-in-out infinite}.t2{animation:tw 4.6s ease-in-out -1.3s infinite}.t3{animation:tw 6.1s ease-in-out -2.2s infinite}}
@keyframes tw{50%{opacity:${1 - LOOK.points.twinkle.depth}}}`;

// The cards start loading once the page has loaded (the clip's first frame first), after CARDS_AFTER_MS even if
// that frame stalls, or as soon as one scrolls into view.
export const CARDS_AFTER_MS = 2500;
const SCRIPT = `{const c=[...document.querySelectorAll("img[data-src]")],s=i=>{if(!i.src)i.src=i.dataset.src},a=()=>c.forEach(s);addEventListener("load",a);setTimeout(a,${CARDS_AFTER_MS});if(self.IntersectionObserver){const o=new IntersectionObserver(e=>{for(const x of e)if(x.isIntersecting){s(x.target);o.unobserve(x.target)}});c.forEach(i=>o.observe(i))}}for(const b of document.querySelectorAll("[data-copy]"))b.addEventListener("click",async()=>{const h=b.querySelector(".hint");try{await navigator.clipboard.writeText(b.dataset.copy);h.textContent="copied";b.classList.add("done")}catch{h.textContent="select and copy"}setTimeout(()=>{h.textContent="copy";b.classList.remove("done")},1800)});`;

let hashes;
export async function cspHash(text) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  let s = "";
  for (const b of d) s += String.fromCharCode(b);
  return `'sha256-${btoa(s)}'`;
}
async function csp() {
  hashes ??= { style: await cspHash(CSS), script: await cspHash(SCRIPT) };
  return [
    "default-src 'none'",
    "img-src 'self'",
    "media-src 'self'",
    "font-src 'self'",
    `style-src ${hashes.style}`,
    `script-src ${hashes.script}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function seedOf(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const f1 = (v) => (Math.round(v * 10) / 10).toString();

function hexMix(a, b, t) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return "#" + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, "0")).join("");
}

// A point is the look's profile, exp(-core·r²) + haloGain·exp(-halo·r²)·(1 − r²)
// with r = 1 at half the point's diameter, plus a faint tail out to twice
// that, standing in for the story's bloom.
const GLOW_REACH = 2;
const BLOOM_TAIL = 0.14;
const GLOW_STOPS = (() => {
  const { core, halo, haloGain } = LOOK.glow;
  const f = (o) => {
    const r = Math.min(1, o * GLOW_REACH);
    return Math.exp(-core * r * r) + haloGain * Math.exp(-halo * r * r) * (1 - r * r) + BLOOM_TAIL * Math.exp(-6 * o * o) * (1 - o);
  };
  return [0, 0.04, 0.08, 0.13, 0.2, 0.3, 0.45, 0.7, 1].map((o) => [o, (f(o) / f(0)).toFixed(3)]);
})();

/**
 * A sky of warm points (their prompts) and cool points (their agents' hours),
 * brighter where the agents worked alone. Seeded by the link id, so each link
 * keeps its own sky.
 */
export function skySvg(seed, numbers) {
  const rnd = mulberry32(seedOf(seed));
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  const P = LOOK.points;
  const warmN = clamp(Math.round(Math.log2(1 + (numbers.prompts ?? 400)) * 6), 12, 90);
  const agentMin = numbers.agentMinutes ?? (numbers.agentHours ?? 40) * 60;
  const aloneMin = numbers.aloneMinutes ?? (numbers.aloneHours ?? 0) * 60;
  const coolN = clamp(Math.round(Math.log2(1 + agentMin) * 20), 60, 320);
  const alone = agentMin ? clamp(aloneMin / agentMin, 0, 1) : 0.4;

  const grads = [];
  for (const [fam, p] of [["w", P.warm], ["c", P.cool]]) {
    for (let k = 0; k < 3; k++) {
      const col = hexMix(p.from, p.to, k / 2);
      grads.push(`<radialGradient id="${fam}${k}">${GLOW_STOPS.map(([o, a]) => `<stop offset="${o}" stop-color="${col}" stop-opacity="${a}"/>`).join("")}</radialGradient>`);
    }
  }
  const layers = [[], [], [], []];
  const dot = (x, y, d, fam, a) => {
    const layer = rnd() < 0.18 ? 1 + Math.floor(rnd() * 3) : 0;
    layers[layer].push(`<circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(d * GLOW_REACH)}" fill="url(#${fam}${Math.floor(rnd() * 3)})" opacity="${a.toFixed(2)}"/>`);
  };
  for (let i = 0; i < coolN; i++) {
    const u = rnd();
    const x = u * 1000;
    const y = 690 - u * 420 + gauss() * 120;
    const isAlone = rnd() < alone;
    const d = (P.cool.size[0] + rnd() * (P.cool.size[1] - P.cool.size[0])) * (isAlone ? P.alone.sizeGain : 1);
    const a = Math.min(1, (P.alpha[0] + rnd() * (P.alpha[1] - P.alpha[0])) * (isAlone ? P.alone.alphaGain : 1) * 0.7);
    dot(x, y, d, "c", a);
  }
  for (let i = 0; i < warmN; i++) {
    const d = P.warm.size[0] + rnd() * (P.warm.size[1] - P.warm.size[0]);
    dot(rnd() * 1000, rnd() * 1000, d, "w", P.alpha[0] + rnd() * (P.alpha[1] - P.alpha[0]));
  }
  const body = layers.map((l, i) => (i === 0 ? l.join("") : `<g class="t${i}">${l.join("")}</g>`)).join("");
  return `<svg class="sky" viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false"><defs>${grads.join("")}</defs>${body}</svg>`;
}

/** Keeps "were away" on one line wherever the page's body says "while you were away", so "away" never wraps alone. */
export const keepBrandWhole = (html) => {
  const at = html.indexOf("<body>");
  return html.slice(0, at) + html.slice(at).replace(/ were away\b/g, " were&nbsp;away");
};

/** look/constellation.json's colour roles: a number takes the colour of what it counts, the name its own. */
const toneOf = (key) => LOOK.roles.numbers[key] ?? LOOK.roles.otherNumbers;

function head({ title, description, canonical, image, imageAlt }) {
  const meta = [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`,
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}">`,
    `<meta name="robots" content="noindex">`,
    `<meta name="theme-color" content="${C.bg}">`,
    `<meta name="referrer" content="no-referrer">`,
    FAVICON_LINKS,
    `<link rel="preload" href="/a/${FONT_FILE}" as="font" type="font/woff2" crossorigin>`,
  ];
  if (canonical) {
    meta.push(
      `<link rel="canonical" href="${esc(canonical)}">`,
      `<meta property="og:type" content="website">`,
      `<meta property="og:site_name" content="${esc(LOOK.brand.name)}">`,
      `<meta property="og:title" content="${esc(title)}">`,
      `<meta property="og:description" content="${esc(description)}">`,
      `<meta property="og:url" content="${esc(canonical)}">`,
    );
  }
  if (image) {
    meta.push(
      `<meta property="og:image" content="${esc(image)}">`,
      `<meta property="og:image:secure_url" content="${esc(image)}">`,
      `<meta property="og:image:type" content="image/png">`,
      `<meta property="og:image:width" content="1200">`,
      `<meta property="og:image:height" content="675">`,
      `<meta property="og:image:alt" content="${esc(imageAlt)}">`,
      `<meta name="twitter:card" content="summary_large_image">`,
      `<meta name="twitter:title" content="${esc(title)}">`,
      `<meta name="twitter:description" content="${esc(description)}">`,
      `<meta name="twitter:image" content="${esc(image)}">`,
      `<meta name="twitter:image:alt" content="${esc(imageAlt)}">`,
    );
  }
  return `<!doctype html><html lang="en"><head>${meta.join("")}<style>${CSS}</style></head>`;
}

export const copyButton = (cls) =>
  `<button class="${cls}" type="button" data-copy="${esc(LOOK.brand.command)}"><code>${esc(LOOK.brand.command)}</code><span class="hint" aria-live="polite">copy</span></button>`;
const brandBar = () => `<header class="brand"><a class="home" href="/">${esc(LOOK.brand.name)}</a>${copyButton("cmd small")}</header>`;
const quietLinks = (withHome = true) =>
  `<p class="also">${withHome ? `<a href="/" aria-label="${esc(`${HOME_LINK} About ${LOOK.brand.name}`)}">${esc(HOME_LINK)}</a> · ` : ""}<a href="${esc(GITHUB_URL)}">Source on GitHub</a></p>`;
const command = (lead, links = "") => `<div class="cta"><p>${esc(lead)}</p>${copyButton("cmd")}${links}</div>`;

const COUNTS = { 4: "four", 5: "five" };
const bytesText = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${Math.round(n / 1024)} KB`);

/**
 * What the clip says, in the order it says it (render-native/src/clip.rs, `Words`): the sky's number, with the
 * prompts and agent time under it, then the fleet's, then the constellation and the end card. Only numbers the link
 * holds; the clip's date of the peak and its count of subagents are not uploaded, so they are not here.
 */
function clipText(share, named, ending) {
  const n = share.numbers;
  const has = (k) => (n[k] ?? 0) > 0;
  const said = (k) => {
    const s = stat(share, k);
    return `${s.value} ${s.label}`;
  };
  const sky = has("aloneMinutes") ? said("aloneMinutes") : has("agentMinutes") ? `${said("agentMinutes")}, always with them there` : said("prompts");
  const under = has("agentMinutes") ? ` ${said("prompts")}; ${said("agentMinutes")} in all.` : " Their agents’ records are gone.";
  const fleet = (n.peakParallel ?? 0) >= 2 ? `Then ${said("peakParallel")}.` : has("agentMinutes") ? "Then their agents, one at a time." : "";
  return `Their clip plays their year as points of light: ${sky}.${under} ${fleet} It ends on their constellation, ${named} ${ending}`.replace(/\s+/g, " ");
}

async function renderCardPost(meta, origin) {
  const { share, id } = meta;
  const canonical = `${origin}/${id}`;
  const image = `${canonical}/wide.png`;
  const headline = postHeadline(share.numbers, share.headline);
  const name = ARCHETYPE_NAMES[share.archetype];
  const first = stat(share, share.headline[0]);
  const title = `${first.value} ${first.label} · ${name}`;
  const description = `${headline} My constellation: ${name}.`;
  const imageAlt = `${share.year} constellation card. ${description} ${LOOK.brand.command}`;
  const html = `${head({ title, description, canonical, image, imageAlt })}<body><main>
<section class="card-post">
<img src="${esc(image)}" width="1200" height="675" alt="${esc(imageAlt)}">
<h1>${esc(headline)}</h1>
${command("See what your agents ran while you were away", '<p class="also"><a href="/">What is this?</a></p>')}
</section>
</main><script>${SCRIPT}</script></body></html>`;
  return { html: keepBrandWhole(html), csp: await csp() };
}

export async function renderPage(meta, { origin }) {
  if (meta.kind === "card") return renderCardPost(meta, origin);
  const { share, id } = meta;
  const name = ARCHETYPE_NAMES[share.archetype];
  const link = `${origin}/${id}`;
  const media = (slot) => `${origin}/${id}/${slot}.${FILE_SLOTS[slot].ext}`;
  const lead = share.headline.map((k) => stat(share, k));
  const title = `${name} · ${LOOK.brand.name}`;
  const description = `${lead.map((s) => `${s.value} ${s.label}.`).join(" ")} See yours: ${LOOK.brand.command}`;
  const imageAlt = `Their ${share.year} constellation, ${name}: ${lead.map((s) => `${s.value} ${s.label}`).join("; ")}. ${LOOK.brand.name}, ${LOOK.brand.command}`;
  const tagline = ARCHETYPES[share.archetype]?.tagline ?? "";
  // The clip and the cards are pictures of words: these are their words, for anyone who cannot see them.
  const named = tagline ? `${name}, “${tagline}”` : `${name}.`;
  const numbers = lead.map((s) => `${s.value} ${s.label}`);
  const ending = `${LOOK.brand.name} · ${share.year}. ${LOOK.brand.command}`;
  const pictured = `${named} ${numbers.join("; ")}. ${ending}`;
  const clipWords = clipText(share, named, ending);

  const shown = new Set(share.headline);
  const rest = Object.keys(share.numbers).filter((k) => !shown.has(k) && !(k === "voicesHighPct"));
  const more = rest.map((k) => stat(share, k)).map((s) => `<li><b>${esc(s.value)}</b> ${esc(s.label)}</li>`).join("");
  const coverage = !(share.numbers.agentMinutes > 0)
    ? `<p class="note">No agent work was measured.</p>`
    : share.agentWorkFrom
      ? `<p class="note">Agent work on record since ${esc(shortDate(share.agentWorkFrom))}.</p>`
      : "";
  const record = publicRecord(meta);
  const clip = meta.files.clip;
  const feedClip = clip.width === 1080 && clip.height === 1350;

  const uploaded = Object.keys(FILE_SLOTS).filter((s) => meta.files[s]);
  const fileRows = uploaded
    .map((s) => `<tr><td>${esc(UPLOADED_NAMES[s])}</td><td>${esc(bytesText(meta.files[s].bytes))}</td><td>${esc(meta.files[s].sha256)}</td></tr>`)
    .join("");
  const card = (slot) => {
    const img = (src) => `<img ${src} width="${meta.files[slot].width}" height="${meta.files[slot].height}" loading="lazy" decoding="async" alt="${esc(`Card, ${SLOT_CAPTIONS[slot]}: ${pictured}`)}">`;
    return `<figure class="${slot}"><a href="${esc(media(slot))}">${img(`data-src="${esc(media(slot))}"`)}<noscript>${img(`src="${esc(media(slot))}"`)}</noscript></a><figcaption><span>${esc(SLOT_CAPTIONS[slot])}</span><a href="${esc(media(slot))}" download="while-you-were-away-${slot}.png">save</a></figcaption></figure>`;
  };

  const html = `${head({ title, description, canonical: link, image: media("wide"), imageAlt })}<body>${skySvg(id, share.numbers)}<main>
${brandBar()}
<section class="hero">
<div class="facts">
<p class="eyebrow">their ${esc(String(share.year))} constellation</p>
<h1 class="${LOOK.roles.name}">${esc(name)}</h1>
<dl class="big">
${lead.map((s) => `<div><dt>${esc(s.label)}</dt><dd class="${toneOf(s.key)}">${esc(s.value)}</dd></div>`).join("\n")}
</dl>
${more ? `<ul class="more">${more}</ul>` : ""}
${coverage}
${command("See what your agents ran while you were away", quietLinks(true))}
</div>
<figure class="clip${feedClip ? " clip--feed" : ""}"><video controls playsinline ${meta.files.still ? `preload="none" poster="${esc(media("still"))}"` : `preload="metadata"`} width="${esc(clip.width)}" height="${esc(clip.height)}" aria-label="${esc(`${name}: their clip, ${clip.seconds ?? 12} seconds`)}" aria-describedby="clip-words"><source src="${esc(media("clip"))}#t=0.001" type="video/mp4"></video><figcaption class="sr" id="clip-words">${esc(clipWords)}</figcaption></figure>
</section>
<section class="cards" aria-label="cards">
<h2>The cards</h2>
<div class="grid">${card("wide")}${card("story")}${card("feed")}</div>
</section>
<details class="uploaded" id="uploaded">
<summary>Exactly what was uploaded</summary>
<p>The story was made on their machine from their agents’ history. When they asked for a link, it showed them this list and uploaded only these ${COUNTS[uploaded.length]} files and the numbers below, after they said yes. No prompts, no project names, no paths. No account, no cookies, no analytics.</p>
<table class="files"><tr><th>file</th><th>size</th><th>SHA-256</th></tr>${fileRows}</table>
<pre>${esc(JSON.stringify(record.share, null, 2))}</pre>
<p>Only the person who made this link holds its delete code. Otherwise it is removed on ${esc(shortDate(record.expiresAt))}. <a href="${esc(`${link}/share.json`)}">share.json</a></p>
</details>
<p class="maker">Made this link? Delete it with the command wywa printed.</p>
<footer><a href="#uploaded">made on their machine; only these files were uploaded</a><span><a href="/">${esc(LOOK.brand.name)}</a> · <a href="${esc(GITHUB_URL)}">GitHub</a> · ${esc(LOOK.brand.command)}</span></footer>
</main><script>${SCRIPT}</script></body></html>`;
  return { html: keepBrandWhole(html), csp: await csp() };
}

export async function renderHome({ origin }) {
  const html = `${head({ title: LOOK.brand.name, description: `What your coding agents ran while you were away. ${LOOK.brand.command}`, canonical: `${origin}/` })}<body>${skySvg("home", {})}<main>
${brandBar()}
<section class="lone">
<h1>What your agents ran while you were away</h1>
<p>One command reads your coding agents’ history on your own machine and plays it back as a sky of light. Your recap stays on your machine by default. ${POST_UPLOAD_PROMISE} A full share link asks first and uploads only the cards, the clip, its first frame and the numbers on them.</p>
${command("Run it", quietLinks(false))}
</section>
</main><script>${SCRIPT}</script></body></html>`;
  return { html: keepBrandWhole(html), csp: await csp() };
}

export async function renderMissing({ origin }) {
  const html = `${head({ title: `Gone · ${LOOK.brand.name}`, description: "This link was deleted or has expired." })}<body>${skySvg("gone", { prompts: 12, agentHours: 1 })}<main>
${brandBar()}
<section class="lone">
<h1>This link is gone</h1>
<p>The person who made it deleted it, or it expired. Nothing else was kept.</p>
${command("Make your own", quietLinks(true))}
</section>
</main><script>${SCRIPT}</script></body></html>`;
  return { html: keepBrandWhole(html), csp: await csp() };
}

