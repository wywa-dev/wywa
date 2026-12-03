import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { CARDS_AFTER_MS, renderPage } from "../server/page.mjs";
import { shareFromRecap } from "../shared/safe-json.mjs";
import { sampleRecap } from "./synthetic.mjs";

/**
 * The link page's script gives the cards their images after the page loads, so the clip's first frame comes first.
 * When that frame stalls, the page never loads; these run the page's own script with nothing loading at all.
 */
const file = (width, height) => ({ bytes: 1000, sha256: "a".repeat(64), width, height });
const meta = {
  id: "cardstest",
  share: shareFromRecap(sampleRecap()),
  files: { clip: { ...file(1080, 1350), seconds: 14 }, still: file(1080, 1350), wide: file(1200, 675), story: file(1080, 1920), feed: file(1080, 1350) },
  createdAt: 0,
  expiresAt: 30 * 86400_000,
};

/** The page's script run against its three cards, with the clock, the load event and scrolling in the test's hands. */
async function page() {
  const html = (await renderPage(meta, { origin: "http://127.0.0.1:1" })).html;
  const script = /<script>([^<]*)<\/script>/.exec(html)[1];
  const cards = [...html.replace(/<noscript>.*?<\/noscript>/gs, "").matchAll(/<img data-src="([^"]+)"/g)].map((m) => ({ dataset: { src: m[1] }, src: "" }));
  assert.equal(cards.length, 3);
  const loads = [];
  const timers = [];
  let seen;
  const context = {
    document: { querySelectorAll: (q) => (q === "img[data-src]" ? cards : []) },
    addEventListener: (type, f) => type === "load" && loads.push(f),
    setTimeout: (f, ms) => timers.push({ f, ms }),
    IntersectionObserver: class {
      constructor(f) {
        seen = (card) => f([{ isIntersecting: true, target: card }]);
      }
      observe() {}
      unobserve() {}
    },
  };
  context.self = context;
  vm.runInNewContext(script, context);
  return { cards, load: () => loads.forEach((f) => f()), wait: (ms) => timers.filter((t) => t.ms <= ms).forEach((t) => t.f()), seen: (i) => seen(cards[i]) };
}

test("with the clip's first frame stalled, the cards load after a bounded wait", async () => {
  const p = await page();
  assert.ok(CARDS_AFTER_MS >= 2000 && CARDS_AFTER_MS <= 3000);
  p.wait(CARDS_AFTER_MS - 1);
  assert.ok(p.cards.every((c) => !c.src), "no card before the wait");
  p.wait(CARDS_AFTER_MS);
  assert.deepEqual(p.cards.map((c) => c.src), p.cards.map((c) => c.dataset.src));
});

test("a card that scrolls into view loads at once, and the rest when the page loads", async () => {
  const p = await page();
  p.seen(1);
  assert.deepEqual(p.cards.map((c) => !!c.src), [false, true, false]);
  p.load();
  assert.deepEqual(p.cards.map((c) => c.src), p.cards.map((c) => c.dataset.src));
});
