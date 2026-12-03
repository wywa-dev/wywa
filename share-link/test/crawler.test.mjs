import assert from "node:assert/strict";
import { test } from "node:test";
import { ARCHETYPE_NAMES } from "../server/copy.mjs";
import { createLink, deleteLink } from "../client/upload.mjs";
import { inspectPng } from "../shared/media.mjs";
import { withServer } from "./helpers.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { shareFromRecap } from "../shared/safe-json.mjs";
import { REPO, syntheticFiles, syntheticShare } from "./synthetic.mjs";

const CRAWLERS = {
  x: "Twitterbot/1.0",
  facebook: "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
  linkedin: "LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)",
  bluesky: "Mozilla/5.0 (compatible; Bluesky Cardyb/1.1; +mailto:support@bsky.app)",
  slack: "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
  discord: "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
};

const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** What a card crawler reads: <meta property|name content> pairs in <head>, first value wins. */
function readMeta(html) {
  const head = html.slice(0, html.indexOf("</head>"));
  const tags = {};
  for (const m of head.matchAll(/<meta\s+([^>]+?)\s*\/?>/g)) {
    const attrs = Object.fromEntries([...m[1].matchAll(/([a-z:-]+)="([^"]*)"/g)].map((a) => [a[1], decode(a[2])]));
    const key = attrs.property ?? attrs.name;
    if (key && attrs.content !== undefined && !(key in tags)) tags[key] = attrs.content;
  }
  const title = /<title>([^<]*)<\/title>/.exec(head)?.[1];
  return { tags, title: title && decode(title), headBytes: Buffer.byteLength(head) };
}

test("the link unfurls as a large image card for every crawler", async () => {
  await withServer({}, async (server) => {
    const link = await createLink({ endpoint: server.url, files: syntheticFiles(), share: syntheticShare() });
    const robots = await (await fetch(`${server.url}/robots.txt`)).text();
    assert.match(robots, /User-agent: \*\nAllow: \//);

    let first;
    for (const [who, ua] of Object.entries(CRAWLERS)) {
      const res = await fetch(link.url, { headers: { "user-agent": ua, accept: "text/html" }, redirect: "manual" });
      assert.equal(res.status, 200, who);
      assert.match(res.headers.get("content-type"), /^text\/html/);
      const html = await res.text();
      first ??= html;
      assert.equal(html, first, `${who} sees the same page as everyone`);
      const { tags, title, headBytes } = readMeta(html);
      assert.ok(headBytes < 16_384, `the head is ${headBytes} bytes; some crawlers stop reading early`);

      assert.equal(title, `${ARCHETYPE_NAMES.foreman} · while you were out`);
      assert.equal(tags["og:title"], title);
      assert.equal(tags["og:type"], "website");
      assert.equal(tags["og:site_name"], "while you were out");
      assert.equal(tags["og:url"], link.url);
      assert.equal(tags["og:description"], "188 hours their agents worked without them. 21 agents at once, at their peak. See yours: npx whileyouwereout");
      assert.equal(tags["og:image"], `${link.url}/wide.png`);
      assert.equal(tags["og:image:width"], "1200");
      assert.equal(tags["og:image:height"], "675");
      assert.equal(tags["og:image:type"], "image/png");
      assert.ok(tags["og:image:alt"].includes("npx whileyouwereout"));
      assert.equal(tags["twitter:card"], "summary_large_image");
      assert.equal(tags["twitter:image"], tags["og:image"]);
      assert.equal(tags["twitter:title"], title);
      assert.ok(tags.description.length <= 200);

      const img = await fetch(tags["og:image"], { headers: { "user-agent": ua } });
      assert.equal(img.status, 200);
      assert.equal(img.headers.get("content-type"), "image/png");
      const bytes = new Uint8Array(await img.arrayBuffer());
      assert.ok(bytes.length < 5 * 1024 * 1024, "X and LinkedIn take images under 5 MB");
      const png = inspectPng(bytes);
      assert.deepEqual([png.width, png.height], [1200, 675]);
    }
    await deleteLink(link);
    const gone = await fetch(link.url, { headers: { "user-agent": CRAWLERS.x } });
    assert.equal(gone.status, 404);
    assert.ok(!("og:image" in readMeta(await gone.text()).tags), "a deleted link unfurls to nothing personal");
  });
});

test("the page and its unfurl lead as the post does: agents at once with no time alone, minutes under an hour, prompts alone with no agent records", async () => {
  const edge = (f) => JSON.parse(readFileSync(join(REPO, "fixtures/edge", `${f}.json`), "utf8"));
  const day = edge("single-prompt");
  day.period.from = day.period.to = "2026-10-22";
  day.agentWork.minutes = day.agentWork.minutesAlone = 0;
  await withServer({}, async (server) => {
    for (const [f, want, note] of [
      ["one-day", "1 prompt they sent. See yours: npx whileyouwereout", "No agent work was measured."],
      ["zero-alone", "17 agents at once, at their peak. 417 hours their agents worked. See yours: npx whileyouwereout", "Agent work on record since 17 Aug 2026."],
      ["single-prompt", "7 minutes their agents worked without them. 1 prompt they sent. See yours: npx whileyouwereout", null],
      ["prompts-only", "6,064 prompts they sent. See yours: npx whileyouwereout", "No agent work was measured."],
    ]) {
      const link = await createLink({ endpoint: server.url, files: syntheticFiles(), share: shareFromRecap(f === "one-day" ? day : edge(f)) });
      const html = await (await fetch(link.url, { headers: { "user-agent": CRAWLERS.x } })).text();
      const { tags } = readMeta(html);
      assert.equal(tags["og:description"], want, f);
      assert.equal(tags["twitter:description"], want, f);
      const big = [...html.matchAll(/<dt>([^<]*)<\/dt><dd class="[a-z]+">([^<]*)<\/dd>/g)].map((m) => `${decode(m[2])} ${decode(m[1])}.`).join(" ");
      assert.equal(`${big} See yours: npx whileyouwereout`, want, `${f}: the page's big numbers`);
      assert.equal(/<p class="note">([^<]*)<\/p>/.exec(html)?.[1] ?? null, note, `${f}: the coverage note matches the story's`);
      assert.ok(html.slice(html.indexOf("<body>")).includes("while you were&nbsp;out") && !/ were out/.test(html.slice(html.indexOf("<body>"))), `${f}: "were out" never wraps apart`);
      await deleteLink(link);
    }
  });
});
