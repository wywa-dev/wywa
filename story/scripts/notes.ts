import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "playwright";
import { sampleRecap } from "../../fixtures/gen";
import { rulesVoices, voicesLine } from "../src/beats";
import { NOTE_SCENES } from "../src/insights";
import { DIST, launch, openStory } from "./browser";
import { contradictions } from "../../share-link/shared/claims.mjs";
import { agentLinesOf, syntheticInsights } from "./insights-fixture";
import { buildFactsPack } from "../../cli/lib/agent/facts-pack.js";
import { groundInsights } from "../../cli/lib/agent/grounding.js";
import { notesRequest } from "../../cli/lib/agent/notes.js";
import { runAgent } from "../../cli/lib/agent/runner.js";
import { fillPage, writePage } from "../../cli/lib/page.js";

/**
 * The smarter mode's notes in the story, with synthetic notes for the sample: `bun scripts/notes.ts [--headed]`.
 * Each scene's note on its last beat, the agent's tagline and the sampled voices range in the fleet, at both shapes; Hide personal
 * text; notes for another recap and `pending` leaving the rules' lines; the card and the post unchanged; and notes
 * written into the page's file while it plays reaching only the beats not yet entered, then `none` clearing them. Trust
 * with the sampled correction range, without it, the range arriving late, and a light year.
 */
const recap = sampleRecap() as any;
const HASH = "synthetic-sample-hash";
const notes = syntheticInsights(recap, HASH);
const identity = { generatedAt: recap.generatedAt, hash: HASH };
const ready = { state: "ready", data: notes };
const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail = "") => results.push([name, ok, detail]);
const lines = Object.fromEntries(Object.entries(notes.scenes).map(([k, v]) => [k, v?.text ?? ""]));
/** Two voices, a line in the fleet's last beat: the sampled range (9–18%) with notes, the rules' range without. */
const SAMPLED_VOICES = voicesLine(notes.voices!.lowPct, notes.voices!.highPct)!;
const RULE_VOICES = voicesLine(...rulesVoices(recap.voices)!)!;

/**
 * Every string each beat says: what it draws once it has settled, with wrapped lines whole, then what it says only in
 * the text version (`story.more`), where the smarter mode's scene notes go. With `framed`, the drawn words alone.
 */
const drawn = (page: Page, framed = false) =>
  page.evaluate((framed) => {
    const s = (window as any).story;
    s.audit.on = true;
    const out: Record<string, string[]> = {};
    s.beats.forEach((b: any, bi: number) => {
      s.renderAt(b.end - 420);
      const parts = new Set(s.audit.wraps.flatMap((w: any) => w.lines));
      // A wrapped line can be recorded twice (its wrap and its join): each whole sentence once.
      out[b.id] = [...new Set<string>(s.audit.wraps.map((w: any) => w.whole)), ...s.audit.draws.filter((d: any) => d.a > 0.05 && !parts.has(d.s)).map((d: any) => d.s), ...(framed ? [] : s.more(bi))];
    });
    s.audit.on = false;
    return out;
  }, framed);
const drawer = (page: Page) =>
  page.evaluate(() => ({ button: !(document.getElementById("notes-btn") as HTMLButtonElement).hidden, items: [...document.querySelectorAll("#notes-list .notes-item")].map((e) => e.textContent ?? "") }));
const share = (page: Page) =>
  page.evaluate(async () => {
    const s = (window as any).story;
    const bytes = new Uint8Array(await (await s.wideCard()).arrayBuffer());
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hash.slice(0, 16)} ${s.post().length}`;
  });
const has = (d: Record<string, string[]>, beat: string, text: string) => !!d[beat]?.some((s) => s === text);
const RANGE = "14–22% of your messages corrected an agent, about 1 in 6.";
const SHORT_ESTIMATE = "Corrections estimated from 280 of your messages.";
const ESTIMATE = "Each message in that sample was read by the agent that received it: claude.";
const NEEDS_SMARTER = "Corrections need the smarter mode.";
/** Every line Trust says that speaks of corrections. */
const correctionLines = (d: Record<string, string[]>) => (d.trust ?? []).filter((s) => /correct/i.test(s));
const starts = (d: Record<string, string[]>, beat: string, text: string) => !!d[beat]?.some((s) => s.startsWith(text));
const anywhere = (d: Record<string, string[]>, text: string) => Object.values(d).some((xs) => xs.includes(text));

const browser = await launch(process.argv.includes("--headed"));
try {
  {
    const payload = "<img src=x onerror=alert(event)> and </script>";
    const raw = { tagline: null, scenes: {}, portrait: { text: payload, facts: [] }, projectSummaries: [] };
    const standIn = `for await (const _ of process.stdin) {} console.log(${JSON.stringify(JSON.stringify({ structured_output: raw }))});`;
    const pack = buildFactsPack(recap, 0, "claude");
    const result = await runAgent("claude", { bin: process.execPath, args: ["-e", standIn, "--"] }, notesRequest(pack));
    const data = groundInsights(result, pack, recap, identity);
    const dir = mkdtempSync(join(tmpdir(), "wywo-notes-markup-"));
    const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (d) => { errors.push(d.type()); void d.dismiss(); });
    try {
      const file = join(dir, "story.html");
      writePage(readFileSync(DIST, "utf8"), { recap, recapIdentity: identity, insights: { state: "ready", data } }, file);
      await page.goto(`${pathToFileURL(file).href}?nosound=1&paused=1&t=999999&frame=portrait`);
      await page.waitForFunction(() => typeof (window as any).story?.renderAt === "function");
      const intact = await page.evaluate((expected) => {
        const slot = document.getElementById("wywo-insights");
        return JSON.parse(slot?.textContent ?? "null")?.data.portrait === null && !document.body.innerHTML.includes(expected);
      }, payload);
      const opened = await page.click("#notes-btn", { timeout: 5000 }).then(() => true, () => false);
      const shown = opened && await page.locator("#notes-list").evaluate((list, expected) =>
        !list.textContent?.includes(expected) && !list.querySelector("img"), payload);
      check("a stand-in agent's markup is dropped by the check, and the page slot remains valid",
        Boolean(intact && shown && !errors.length), errors.join(" | "));
    } finally {
      await page.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const base: { card?: string } = {};
  for (const shape of ["portrait", "wide"]) {
    const page = await openStory(browser, `paused=1&nosound=1&frame=${shape}`, recap, shape === "wide" ? { width: 960, height: 540 } : { width: 540, height: 960 }, 1, { __insights: ready, __recapIdentity: identity });
    const d = await drawn(page);
    const framed = await drawn(page, true);
    const beats = Object.keys(d);
    const last = (scene: string) => (page.evaluate((sc) => (window as any).story.beats.filter((b: any) => b.scene === sc).pop()?.id, scene) as Promise<string>);
    const drawerItems = (await drawer(page)).items;
    for (const scene of NOTE_SCENES) {
      if (!lines[scene]) continue;
      const host = await last(scene);
      const others = beats.filter((b) => b !== host && (anywhere({ [b]: d[b] }, lines[scene]) || anywhere({ [b]: framed[b] }, lines[scene])));
      check(`${shape}: the ${scene} note is drawn on the scene's last beat, ${host}, said there in the text version, on no other beat, and listed in the drawer`, has(framed, host, lines[scene]) && has(d, host, lines[scene]) && others.length === 0 && drawerItems.some((x) => x.endsWith(lines[scene])), others.join(", "));
    }
    check(`${shape}: the agent's tagline takes the archetype's place on the name beat`, has(d, "name", notes.tagline!.text) && !anywhere(d, "You kept a whole section playing at once."), "");
    check(`${shape}: Trust adds the sampled correction range and how it was sampled, and no count`, has(framed, "trust", RANGE) && has(framed, "trust", SHORT_ESTIMATE) && has(d, "trust", ESTIMATE) && correctionLines(d).length === 2, correctionLines(d).join(" | "));
    check(`${shape}: there is no Two voices scene`, !beats.includes("voices"), beats.join(", "));
    const fleet = await last("fleet");
    check(`${shape}: the fleet's Two voices line gives the sampled range, and no other beat does`, has(d, fleet, SAMPLED_VOICES) && beats.filter((b) => anywhere({ [b]: d[b] }, SAMPLED_VOICES)).length === 1, (d[fleet] ?? []).join(" | ").slice(0, 200));
    const dr = await drawer(page);
    const sceneNotes = NOTE_SCENES.filter((sc) => lines[sc]).length;
    check(`${shape}: the Agent notes drawer offers both insights, each scene's note and the projects`, dr.button && dr.items.length === 2 + sceneNotes + 1 && dr.items.at(-1)!.startsWith("What you builtpersonal") && NOTE_SCENES.every((sc) => !lines[sc] || dr.items.some((x) => x.endsWith(lines[sc]))), dr.items.map((x) => x.slice(0, 30)).join(" | "));
    if (shape === "portrait") base.card = await share(page);
    check(`${shape}: no page error and no request`, page.errLog.length === 0 && page.netLog.length === 0, [...page.errLog, ...page.netLog].join(" | "));
    await page.close();
  }

  {
    const page = await openStory(browser, "paused=1&nosound=1&hide=1", recap, undefined, 1, { __insights: ready, __recapIdentity: identity });
    const d = await drawn(page);
    const dr = await drawer(page);
    check("hidden: the frames draw only the rules' own notes, and the drawer keeps the SAFE ones", !anywhere(d, lines.built) && !anywhere(d, lines.sky) && dr.items.some((x) => x.endsWith(lines.sky)) && has(d, "name", notes.tagline!.text), "");
    const safeNotes = NOTE_SCENES.filter((sc) => notes.scenes[sc] && !notes.scenes[sc]!.personal).length;
    const allNotes = NOTE_SCENES.filter((sc) => notes.scenes[sc]).length;
    check("hidden: the drawer keeps the SAFE insight and the SAFE scene notes, with no projects", dr.button && dr.items.length === 1 + safeNotes && dr.items[0].startsWith("Prompt volume") && !dr.items.some((x) => x.includes(lines.built)), dr.items.join(" | "));
    await page.keyboard.press("h");
    const shown = await drawer(page);
    check("H shows the personal notes again", shown.items.length === 2 + allNotes + 1, String(shown.items.length));
    await page.close();
  }

  for (const [name, globals] of [
    ["notes for another recap", { __insights: ready, __recapIdentity: { ...identity, hash: "another-recap" } }],
    ["pending", { __insights: { state: "pending" }, __recapIdentity: identity }],
    ["no identity", { __insights: ready }],
  ] as [string, Record<string, unknown>][]) {
    const page = await openStory(browser, "paused=1&nosound=1", recap, undefined, 1, globals);
    const d = await drawn(page);
    const all = Object.values(d).flat();
    const leaked = [notes.tagline!.text, ...Object.values(lines)].filter((l) => l && all.includes(l));
    const dr = await drawer(page);
    check(`${name}: the rules' lines alone, the rules' voices range, no drawer`, leaked.length === 0 && !anywhere(d, SAMPLED_VOICES) && anywhere(d, RULE_VOICES) && !dr.button, leaked.join(" | "));
    if (name === "notes for another recap") check("the copied card and the post are the same with notes and without", (await share(page)) === base.card, `${base.card} / ${await share(page)}`);
    await page.close();
  }

  {
    const dir = mkdtempSync(join(tmpdir(), "wywo-notes-"));
    const file = join(dir, "story.html");
    const template = readFileSync(DIST, "utf8");
    const other = { ...recap, generatedAt: "2026-11-27T09:00:00", totals: { ...recap.totals, prompts: recap.totals.prompts + 1 } };
    const notesB = syntheticInsights(other, "hash-of-recap-b");
    const write = (recap: unknown, recapIdentity: unknown, insights: unknown) =>
      writePage(template, { recap, recapIdentity, insights, share: { dir: "~/Downloads/while-you-were-away-2026", clip: "pending" } }, file);
    write(recap, identity, { state: "pending" });
    const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
    await page.goto(`${pathToFileURL(file).href}?nosound=1&paused=1&t=17000&frame=portrait`);
    await page.waitForFunction(() => typeof (window as any).story?.renderAt === "function");
    write(other, { generatedAt: other.generatedAt, hash: "hash-of-recap-b" }, { state: "ready", data: notesB });
    await page.waitForTimeout(3600);
    const taken = await page.evaluate(() => (window as any).story.beats.some((b: any) => !!(window as any).story.notesAt(b.start + 1)));
    check("a page rewritten for another recap leaves the playing recap without its notes", !taken, "");
    write(recap, identity, ready);
    const own = await page.waitForFunction(() => !!(window as any).story.notesAt((window as any).story.durationMs), null, { timeout: 8000 }).then(() => true, () => false);
    check("and the playing recap's own notes still arrive", own, "");
    await page.close();
  }

  for (const shape of ["portrait", "wide"]) {
    const vp = shape === "wide" ? { width: 960, height: 540 } : { width: 540, height: 960 };
    const off = await openStory(browser, `paused=1&nosound=1&frame=${shape}`, recap, vp, 1, { __insights: { state: "ready", data: { ...notes, corrections: undefined } }, __recapIdentity: identity });
    const d = await drawn(off);
    check(`${shape}: without the range, Trust shows no correction number and says corrections need the smarter mode`, correctionLines(d).join() === NEEDS_SMARTER && has(d, "trust", "Each red flicker is one of them."), correctionLines(d).join(" | "));
    await off.close();
    const light = JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/edge/light-ten.json"), "utf8"));
    const lightNotes = { ...syntheticInsights(light, "light"), corrections: undefined };
    for (const [name, globals, agent] of [["the rules alone", {}, []], ["notes with no range", { __insights: { state: "ready", data: lightNotes }, __recapIdentity: { hash: "light" } }, agentLinesOf(lightNotes)]] as [string, Record<string, unknown>, string[]][]) {
      const page = await openStory(browser, `paused=1&nosound=1&frame=${shape}`, light, vp, 1, globals);
      const l = await drawn(page);
      const found = contradictions(Object.values(l).flat(), light, { agent });
      check(`${shape}: a light year with ${name} never had to stop an agent, and Trust says nothing of corrections`, has(l, "trust", "You never had to stop an agent.") && correctionLines(l).length === 0 && found.length === 0, [...(l.trust ?? []), ...found].join(" | "));
      await page.close();
    }
  }

  {
    const dir = mkdtempSync(join(tmpdir(), "wywo-notes-"));
    const file = join(dir, "story.html");
    const template = readFileSync(DIST, "utf8");
    const write = (insights: unknown) =>
      writePage(template, { recap, recapIdentity: identity, insights, share: { dir: "~/Downloads/while-you-were-away-2026", clip: "made" } }, file);
    write({ state: "ready", data: { ...notes, corrections: undefined } });
    const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${pathToFileURL(file).href}?nosound=1&t=17000&frame=portrait`);
    await page.waitForFunction(() => !!(window as any).story);
    const before = await page.evaluate(() => { const s = (window as any).story; return !!s.notesAt(s.beats.find((b: any) => b.id === "trust").start + 10)?.corrections; });
    await page.waitForTimeout(800);
    write(ready);
    const arrived = await page.waitForFunction(() => { const s = (window as any).story; return !!s.notesAt(s.beats.find((b: any) => b.id === "trust").start + 10)?.corrections; }, null, { timeout: 8000 }).then(() => true, () => false);
    const passed = await page.evaluate(() => { const s = (window as any).story; return !!s.notesAt(s.beats.find((b: any) => b.id === "alone").start + 10)?.corrections; });
    await page.keyboard.press("Space");
    const d = await drawn(page as any);
    check("a correction range that arrives late reaches Trust while the story plays on", !before && arrived && !passed && has(d, "trust", RANGE) && has(d, "trust", ESTIMATE) && !has(d, "trust", NEEDS_SMARTER), JSON.stringify({ before, arrived, passed, trust: correctionLines(d) }));
    check("late range: no page error", errors.length === 0, errors.join(" | "));
    await page.close();
    rmSync(dir, { recursive: true, force: true });
  }

  {
    const dir = mkdtempSync(join(tmpdir(), "wywo-notes-"));
    const file = join(dir, "story.html");
    const template = readFileSync(DIST, "utf8");
    const write = (insights: unknown) =>
      writePage(template, { recap, recapIdentity: identity, insights, share: { dir: "~/Downloads/while-you-were-away-2026", clip: "made" } }, file);
    write({ state: "ready", data: { ...notes, corrections: undefined } });
    const probe = await openStory(browser, "paused=1&nosound=1", recap);
    const trustAt = await probe.evaluate(() => (window as any).story.beats.find((b: any) => b.id === "trust").start + 1500);
    await probe.close();
    const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${pathToFileURL(file).href}?nosound=1&paused=1&t=${trustAt}&frame=portrait`);
    await page.waitForFunction(() => !!(window as any).story);
    write(ready);
    const later = await page.waitForFunction(() => { const s = (window as any).story; return !!s.notesAt(s.durationMs)?.corrections; }, null, { timeout: 8000 }).then(() => true, () => false);
    const onScreen = await page.evaluate((t) => { const s = (window as any).story; return { pos: s.position(), range: !!s.notesAt(t)?.corrections }; }, trustAt);
    check("a range that lands while Trust is on screen leaves the playing beat as it was", later && onScreen.pos === trustAt && !onScreen.range, JSON.stringify({ later, ...onScreen }));
    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(200);
    const back = await page.evaluate((t) => !!(window as any).story.notesAt(t)?.corrections, trustAt);
    check("and Trust shows it after a step back", back, "");
    check("range on screen: no page error", errors.length === 0, errors.join(" | "));
    await page.close();
    rmSync(dir, { recursive: true, force: true });
  }

  {
    const late = JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/edge/no-trust.json"), "utf8"));
    const page = await openStory(browser, "paused=1&nosound=1", late);
    const d = await drawn(page);
    check("records that start late: Trust says no interruptions are on record, and since when", has(d, "trust", "No interruptions on record.") && starts(d, "trust", "Interruptions since 17 Aug") && !has(d, "trust", "You never had to stop an agent."), (d.trust ?? []).join(" | "));
    await page.close();
  }

  for (const shape of ["portrait", "wide"]) {
    const late = JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/edge/no-trust.json"), "utf8"));
    for (const [hero, lowPct, highPct] of [["up to 6%", 0, 6], ["14–22%", 14, 22]] as [string, number, number][]) {
      const data = { ...syntheticInsights(late, "late"), corrections: { ...notes.corrections!, lowPct, highPct } };
      const page = await openStory(browser, `paused=1&nosound=1&frame=${shape}`, late, shape === "wide" ? { width: 960, height: 540 } : { width: 540, height: 960 }, 1, { __insights: { state: "ready", data }, __recapIdentity: { hash: "late" } });
      const m = await page.evaluate((h) => {
        const s = (window as any).story;
        const b = s.beats.find((x: any) => x.id === "trust");
        s.audit.on = true;
        s.renderAt(b.end - 420);
        const draws = s.audit.draws;
        s.audit.on = false;
        const top = draws.find((d: any) => d.s === h);
        // The label may wrap: its first line starts "of your messages".
        const under = draws.find((d: any) => d.s.startsWith("of your messages"));
        return top && under ? { gap: under.ink[0] - top.ink[1], baseline: top.y0 + (top.y1 - top.y0) * 0.78 } : null;
      }, hero);
      // The hero's baseline on every wide scene (src/column.ts GEO.wide.heroBase), and Trust's in portrait.
      const home = shape === "wide" ? 470 : 476;
      check(`${shape}: the line under the "${hero}" headline keeps 30 px clear of its ink${/[a-z]/.test(hero) ? "" : ", and the headline keeps its place"}`, !!m && m.gap >= 30 && (/[a-z]/.test(hero) || Math.abs(m.baseline - home) < 0.5), JSON.stringify(m));
      await page.close();
    }
  }

  {
    const page = await openStory(browser, "paused=1&nosound=1&hide=1", recap, undefined, 1, { __insights: { state: "ready", data: { ...notes, tagline: { text: "lantern-field set the pace this year.", personal: true } } }, __recapIdentity: identity });
    const d = await drawn(page);
    check("hidden: a personal tagline gives way to the archetype's", !anywhere(d, "lantern-field set the pace this year.") && has(d, "name", "You kept a whole section playing at once."), d.name.join(" | ").slice(0, 120));
    await page.close();
  }

  {
    const body = "Prompts climbed from January to October, and the agents' hours climbed faster, most of all in the weeks after October, when the longest runs and the busiest days of the whole year came close together.";
    const roomy = { ...notes, insights: [1, 2, 3].map((k) => ({ title: `Long note ${k}`, body, personal: false })) };
    const page = await openStory(browser, "paused=1&nosound=1&t=999999", recap, { width: 360, height: 640 }, 1, { __insights: { state: "ready", data: roomy }, __recapIdentity: identity });
    await page.click("#notes-btn");
    await page.keyboard.press("Space");
    await page.waitForTimeout(200);
    const r = await page.evaluate(() => ({ top: document.getElementById("notes-sheet")!.scrollTop, room: document.getElementById("notes-sheet")!.scrollHeight - document.getElementById("notes-sheet")!.clientHeight, pos: (window as any).story.position(), dur: (window as any).story.durationMs }));
    check("Space scrolls the open drawer and leaves the story alone", r.room > 0 && r.top > 0 && r.pos === r.dur, JSON.stringify(r));
    await page.close();
  }

  {
    const sky = "Your agents never worked without you, not for one hour of the whole year, through every week of spring, summer and autumn, whatever the project or the hour.";
    const clock = "Your agents worked alone through the late afternoons, long after your own prompts had slowed down for the day, all through the year.";
    const long = { ...notes, scenes: { ...notes.scenes, sky: { text: sky, personal: false }, clock: { text: clock, personal: false } } };
    const page = await openStory(browser, "paused=1&nosound=1", recap, undefined, 1, { __insights: { state: "ready", data: long }, __recapIdentity: identity });
    const d = await drawn(page);
    const said = Object.values(d).flat();
    const found = contradictions(said, recap, { agent: agentLinesOf(long as typeof notes) });
    check(
      "a note clipped to fit, on one line or two, is still checked whole as the agent's",
      said.includes(sky) && said.includes(clock) && found.length === 2 && found.every((m) => m.startsWith("alone:") && m.includes(`"agent: ${sky}" says none`)),
      found.join(" | "),
    );
    await page.close();
  }

  {
    const dir = mkdtempSync(join(tmpdir(), "wywo-notes-"));
    const file = join(dir, "story.html");
    const template = readFileSync(DIST, "utf8");
    const write = (insights: unknown) =>
      writePage(template, { recap, recapIdentity: identity, insights, share: { dir: "~/Downloads/while-you-were-away-2026", clip: "made" } }, file);
    write({ state: "pending" });
    const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const scenes = (await (async () => {
      await page.goto(`${pathToFileURL(file).href}?nosound=1&t=17000&frame=portrait`);
      await page.waitForFunction(() => !!(window as any).story);
      return page.evaluate(() => (window as any).story.beats.map((b: any) => ({ id: b.id, start: b.start })));
    })()) as { id: string; start: number }[];
    const startOf = (id: string) => scenes.find((b) => b.id === id)!.start;
    await page.waitForTimeout(1000);
    write(ready);
    const took = await page.waitForFunction(() => !!(window as any).story.notesAt((window as any).story.durationMs), null, { timeout: 8000 }).then(() => true, () => false);
    const at = await page.evaluate(() => {
      const s = (window as any).story;
      const pos = s.position();
      const cur = s.beats.filter((b: any) => b.start <= pos).pop();
      return { pos, beat: cur.id, now: !!s.notesAt(pos), later: !!s.notesAt(s.durationMs), sky: !!s.notesAt(s.beats.find((b: any) => b.id === "alone").start + 10) };
    });
    check("a late ready reaches the open page through its own file", took, `at ${Math.round(at.pos)} ms`);
    check("it reaches the beats not yet entered, not the one playing nor those passed", at.later && !at.now && !at.sky, JSON.stringify(at));
    await page.keyboard.press("r");
    await page.waitForTimeout(100);
    const replayed = await page.evaluate((t) => !!(window as any).story.notesAt(t), startOf("alone") + 10);
    check("a replay takes the notes from the first beat", replayed, "");
    await page.keyboard.press("Space");
    write({ state: "none" });
    const cleared = await page.waitForFunction(() => !(window as any).story.notesAt((window as any).story.durationMs), null, { timeout: 8000 }).then(() => true, () => false);
    const dr = await drawer(page);
    check("none clears the notes from the beats not yet entered, and the drawer", cleared && !dr.button, "");
    check("late notes: no page error", errors.length === 0, errors.join(" | "));
    await page.close();
  }

  {
    const dir = mkdtempSync(join(tmpdir(), "wywo-notes-"));
    const file = join(dir, "story.html");
    const template = readFileSync(DIST, "utf8");
    const base = fillPage(template, { recap, recapIdentity: identity, share: { dir: "~/Downloads/while-you-were-away-2026", clip: "made" } });
    const write = (insights: string) => {
      const page = base.replace('<script id="wywo-insights" type="application/json"></script>',
        () => `<script id="wywo-insights" type="application/json">${insights.replace(/</g, "\\u003c")}</script>`);
      writeFileSync(`${file}.tmp`, page);
      renameSync(`${file}.tmp`, file);
    };
    const noVoices = JSON.stringify({ state: "ready", data: { ...notes, voices: null } });
    write(noVoices);
    const page = await browser.newPage({ viewport: { width: 540, height: 960 } });
    await page.goto(`${pathToFileURL(file).href}?nosound=1&paused=1&t=999999&frame=portrait`);
    await page.waitForFunction(() => !!(window as any).story && !(document.getElementById("notes-btn") as HTMLButtonElement).hidden);
    await page.click("#notes-btn");
    await page.evaluate(() => {
      const p = document.querySelector("#notes-list p")!;
      (window as any).__kept = p;
      getSelection()!.selectAllChildren(p);
    });
    await page.waitForTimeout(3600);
    const kept = await page.evaluate(() => ({ same: (window as any).__kept.isConnected, sel: getSelection()!.toString().length }));
    check("polls leave an open drawer and its selected text alone", kept.same && kept.sel > 0, JSON.stringify(kept));
    write('{"state":"ready","data":{"schema":1,"tier"');
    await page.waitForTimeout(3600);
    const after = await page.evaluate(() => ({ notes: !!(window as any).story.notesAt((window as any).story.durationMs), probes: document.querySelectorAll("iframe.probe").length }));
    check("a half-written slot keeps the notes and the poll", after.notes && after.probes === 1, JSON.stringify(after));
    await page.keyboard.press("Escape");
    await page.keyboard.press("r");
    await page.keyboard.press("Space");
    write(JSON.stringify(ready));
    const voiced = await page.waitForFunction(() => { const s = (window as any).story; return !!s.notesAt(s.beats.filter((b: any) => b.scene === "fleet").pop().start + 10)?.voices; }, null, { timeout: 8000 }).then(() => true, () => false);
    check("a second ready brings the sampled voices to the beats not yet entered", voiced, "");
    const dropped = await page.evaluate(async (r) => {
      const dt = new DataTransfer();
      dt.items.add(new File([JSON.stringify({ ...r, period: { ...r.period } })], "recap.json", { type: "application/json" }));
      window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, cancelable: true }));
      await new Promise((res) => setTimeout(res, 2500));
      const s = (window as any).story;
      return { probes: document.querySelectorAll("iframe.probe").length, notes: s.beats.some((b: any) => !!s.notesAt(b.start + 1)), canvases: document.querySelectorAll("#stage canvas").length };
    }, recap);
    check("a dropped recap stops the poll, takes none of the page's notes, and keeps one canvas", dropped.probes === 0 && !dropped.notes && dropped.canvases === 1, JSON.stringify(dropped));
    await page.close();
  }
} finally {
  for (const [n, ok, d] of results) console.log(`${ok ? "pass" : "FAIL"}  ${n}${d ? `  (${d})` : ""}`);
  console.log(`${results.filter((r) => r[1]).length}/${results.length} pass`);
  await browser.close();
  process.exitCode = results.length && results.every((r) => r[1]) ? 0 : 1;
}
