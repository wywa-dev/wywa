import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ARCHETYPE_NAMES, stat } from "../server/copy.mjs";
import { ARCHETYPES, LOOK } from "../server/look.gen.mjs";
import { renderPage } from "../server/page.mjs";
import { shareFromRecap } from "../shared/safe-json.mjs";
import { REPO, sampleRecap } from "./synthetic.mjs";

/**
 * The link page shows a clip and three cards, pictures of words. A screen reader gets those words as text: the clip is
 * described by its own text, and each card's alt carries what the card says.
 */
const file = (width, height) => ({ bytes: 1000, sha256: "a".repeat(64), width, height });
const metaFor = (share) => ({
  id: "accesstest",
  share,
  files: { clip: { ...file(1008, 1792), seconds: 12 }, still: file(1008, 1792), wide: file(1200, 675), story: file(1080, 1920), feed: file(1080, 1350) },
  createdAt: 0,
  expiresAt: 30 * 86400_000,
});
const text = (html) => html.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
const recaps = [
  ["the sample", sampleRecap()],
  ["prompts only", JSON.parse(readFileSync(join(REPO, "fixtures/edge/prompts-only.json"), "utf8"))],
];

for (const [name, recap] of recaps)
  test(`the clip's and cards' words are text on the link page: ${name}`, async () => {
    const share = shareFromRecap(recap);
    const html = text((await renderPage(metaFor(share), { origin: "http://127.0.0.1:1" })).html);
    const video = /<video\b[^>]*>/.exec(html)?.[0] ?? "";
    const id = /aria-describedby="([^"]+)"/.exec(video)?.[1];
    assert.ok(id, "the video is described by text");
    const described = new RegExp(`<[a-z]+ [^>]*id="${id}"[^>]*>([^<]*)<`).exec(html)?.[1] ?? "";
    const alts = [...html.replace(/<noscript>.*?<\/noscript>/gs, "").matchAll(/<img [^>]*alt="([^"]*)"/g)].map((m) => m[1]);
    assert.equal(alts.length, 3, "three cards");
    const tagline = ARCHETYPES[share.archetype].tagline;
    const words = [ARCHETYPE_NAMES[share.archetype], tagline, `${LOOK.brand.name} · ${share.year}`, LOOK.brand.command, ...share.headline.map((k) => stat(share, k).value)];
    for (const w of words) {
      assert.ok(described.includes(w), `the clip's text says ${JSON.stringify(w)}: ${described}`);
      for (const alt of alts) assert.ok(alt.includes(w), `a card's alt says ${JSON.stringify(w)}: ${alt}`);
    }
  });

const render = async (recap) => text((await renderPage(metaFor(shareFromRecap(recap)), { origin: "http://127.0.0.1:1" })).html);
const caption = (html) => /id="clip-words">([^<]*)</.exec(html)?.[1] ?? "";

test("the clip's text is visually hidden, never display: none, so a screen reader still reads it", async () => {
  const html = await render(sampleRecap());
  const cls = /<figcaption class="([^"]+)" id="clip-words">/.exec(html)?.[1];
  assert.ok(cls, "the clip's text is a caption with a class");
  const rule = new RegExp(`\\.${cls}\\{([^}]*)\\}`).exec(html)?.[1] ?? "";
  assert.match(rule, /clip-path:inset\(50%\)/, `.${cls} clips its box: ${rule}`);
  assert.match(rule, /position:absolute/);
  assert.doesNotMatch(rule, /display:\s*none|visibility:\s*hidden/);
  const share = shareFromRecap(sampleRecap());
  for (const k of share.headline) assert.ok(caption(html).includes(stat(share, k).label), `the caption carries the label ${JSON.stringify(stat(share, k).label)}`);
});

test("the clip's text follows the clip: the sky's number, then the fleet's", async () => {
  const zero = JSON.parse(readFileSync(join(REPO, "fixtures/edge/zero-alone.json"), "utf8"));
  const share = shareFromRecap(zero);
  assert.deepEqual(share.headline, ["peakParallel", "agentMinutes"], "a recap that leads with the fleet");
  const said = caption(await render(zero));
  const sky = said.indexOf(`${stat(share, "agentMinutes").value} ${stat(share, "agentMinutes").label}`);
  const fleet = said.indexOf(`${stat(share, "peakParallel").value} ${stat(share, "peakParallel").label}`);
  assert.ok(sky >= 0 && fleet > sky, `agent time before agents at once: ${said}`);
});
