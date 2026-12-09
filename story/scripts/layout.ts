import type { Browser, Page } from "playwright";
import { resolve } from "node:path";
import { sampleRecap } from "../../fixtures/gen";
import { GEO, HINT_UNTIL_MS } from "../src/column";
import { DIST, launch } from "./browser";
import { layoutFixtures } from "./layout-fixtures";
import { longestNotes } from "./insights-fixture";
import { FULLSCREEN_LABELS, SOUND_LABELS } from "../src/labels";

/**
 * The layout's invariants, on every frame the story can show (make check-story): `bun scripts/layout.ts [--dist=page]
 * [--only=name]`. Synthetic recaps only.
 *
 * 1. Every fixture at 16:9 and 9:16, at six moments in each beat (a tenth, three tenths, half and seven tenths in, its
 *    settled frame and its last) and every quarter second of the page's startup hint: every drawn word stays inside the
 *    frame and clear of every other, the figure's own labels, keys and legend included; and each scene's note stands
 *    centred on its column, within 3 px, and on portrait at least 48 px in from the frame's sides.
 * 2. Across a matrix of viewports (phones in portrait and landscape, and windows 441 to 560 px wide, with safe-area
 *    insets of 0, 34 and 47 px on every side, 1024 × 600 and a desktop), on the bundled sample (with its tag) and on a
 *    recap of one's own, with every label each toggle can show, the page's own controls as the browser places them, in
 *    the frame's units: no word of any frame sits under the Paused control or a toggle of the top row, and none drawn
 *    before HINT_UNTIL_MS sits under the hint. And no toggle over the sample tag or another toggle, all inside the safe
 *    area; the pause mark, playing or paused, clear of the startup hint; the frame in one place whatever Sound says,
 *    outside fullscreen and in it, moving only as fullscreen starts or ends and back in place once it ends; Fullscreen's
 *    label matching the state; and the Play screen's frame, whose star stands on the story's first spark, lying on the
 *    story's.
 * Each fixture is tried twice: with the rules' own scene notes, and with the longest note an agent may write on every
 * scene (NOTE_MAX characters), as the smarter mode's notes are drawn.
 * Prints the coverage, where the control and hint reach on each stage (src/column.ts lays the foot out against them),
 * and the first 200 violations (`--all` for every one), and fails on any.
 */
const args = process.argv.slice(2);
const dist = resolve(args.find((a) => a.startsWith("--dist="))?.slice(7) ?? DIST);
const only = args.find((a) => a.startsWith("--only="))?.slice(7);
/** How far in from the frame's sides every word stays, in its units. */
const MARGIN = 8;
/** The centre of the column a scene's note stands on, and how far in from the portrait frame's sides it keeps. */
const COLUMN = { wide: GEO.wide.cx, portrait: GEO.portrait.cx };
const NOTE_EDGE = 48;

type Box = { s: string; a: number; x0: number; y0: number; x1: number; y1: number; note?: boolean };
type Moment = { ms: number; beat: string; boxes: Box[] };

const longest = (recap: unknown) => ({ __insights: { state: "ready", data: longestNotes(recap, "layout") }, __recapIdentity: { hash: "layout" } });
const cases = layoutFixtures()
  .filter((c) => !only || c.name === only)
  .flatMap((c) => [{ ...c, globals: {} }, { ...c, name: `${c.name}+longest-notes`, globals: longest(c.recap) }]);

async function open(browser: Browser, query: string, recap: unknown, viewport: { width: number; height: number }, globals: Record<string, unknown> = {}) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  await page.addInitScript(([r, g]) => Object.assign(window as any, { __recap: r }, g), [recap, globals] as const);
  await page.goto(`file://${dist}?${query}`);
  await page.waitForFunction(() => typeof (window as any).story?.auditTextAt === "function", null, { timeout: 30000 });
  return page;
}

/** Every moment's drawn words, in the frame's units. */
async function moments(page: Page): Promise<{ frame: [number, number]; moments: Moment[] }> {
  return page.evaluate(
    ({ hintUntil }) => {
      const s = (window as any).story;
      const out: Moment[] = [];
      // The scene notes the story may draw, the rules' and the film's, to tell their lines from the rest.
      const texts = (n: any) => (n ? [n.text, n.safe].filter((t) => typeof t === "string") : []);
      const notes = new Set([...Object.values(s.synthesis.notes).flatMap(texts), ...Object.values(s.film()?.scenes ?? {}).flatMap(texts)]);
      const take = (ms: number, beat: string) => {
        s.audit.on = true;
        s.audit.draws.length = 0;
        s.audit.wraps.length = 0;
        s.auditTextAt(ms);
        const parts = new Set(s.audit.wraps.filter((w: any) => notes.has(w.whole)).flatMap((w: any) => w.lines));
        out.push({ ms, beat, boxes: s.audit.draws.filter((d: any) => d.a > 0.05).map((d: any) => ({ s: d.s, a: d.a, x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1, note: notes.has(d.s) || parts.has(d.s) })) });
        s.audit.on = false;
      };
      for (const b of s.beats) {
        const len = b.end - b.start;
        for (const f of [0.1, 0.3, 0.5, 0.7]) take(Math.round(b.start + len * f), b.id);
        take(Math.round(b.end - 420), b.id);
        take(Math.round(b.end - 1), b.id);
      }
      for (let ms = 250; ms < hintUntil; ms += 250) {
        const bi = s.beatAt(ms);
        take(ms, s.beats[bi].id);
      }
      return { frame: s.frame, moments: out };
    },
    { hintUntil: HINT_UNTIL_MS },
  );
}

const meets = (p: { x0: number; y0: number; x1: number; y1: number }, q: { x0: number; y0: number; x1: number; y1: number }, w = 0, h = 0) =>
  Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0) > w && Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0) > h;

/** The viewports the page's controls are measured in, with the safe-area insets each is tried with. */
const PHONES: [number, number][] = [
  [320, 568],
  [375, 667],
  [390, 844],
  [430, 932],
];
/** Windows from 441 to 560 px wide, where the startup hint must still clear the Paused control. */
const BETWEEN: [number, number][] = [
  [450, 700],
  [500, 700],
  [540, 430],
];
const VIEWPORTS: { width: number; height: number; inset: number }[] = [
  ...PHONES.flatMap(([w, h]) => [0, 34, 47].flatMap((inset) => [{ width: w, height: h, inset }, { width: h, height: w, inset }])),
  ...BETWEEN.flatMap(([width, height]) => [0, 34, 47].map((inset) => ({ width, height, inset }))),
  { width: 1024, height: 600, inset: 0 },
  { width: 1440, height: 900, inset: 0 },
];

type Zone = { x0: number; y0: number; x1: number; y1: number };
/**
 * The page's Paused control, startup hint and top row of toggles, shown as they would be, in the frame's units, as the
 * frame is placed for each way the row can look, outside fullscreen and in it, and the stage's shape; and where the
 * page's own controls break their rules, on the bundled sample (`sample`, with its tag) or on a recap of one's own: a
 * toggle of the top row over the sample tag or another toggle, or past the safe area, with every label Sound can show;
 * the frame moving within a fullscreen state, or not coming back when fullscreen ends without the window changing
 * size; Fullscreen's label disagreeing with the state; the Play screen's frame off the story's; and the pause mark,
 * playing or paused, under the startup hint.
 */
async function zones(browser: Browser, v: { width: number; height: number; inset: number }, sample: boolean): Promise<{ shape: string; zones: { pause: Zone; hint: Zone; toggles: (Zone & { s: string })[] }[]; row: string[] }> {
  const page = await browser.newPage({ viewport: { width: v.width, height: v.height }, deviceScaleFactor: 1 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: { top: v.inset, left: v.inset, bottom: v.inset, right: v.inset } } as never);
  if (!sample) await page.addInitScript((r) => ((window as any).__recap = r), sampleRecap());
  await page.goto(`file://${dist}?nosound=1`);
  await page.waitForFunction(() => typeof (window as any).story?.auditTextAt === "function", null, { timeout: 30000 });
  await page.evaluate(() => {
    const pm = document.getElementById("playmark")!;
    pm.hidden = false;
    pm.dataset.state = "paused";
    const hint = document.getElementById("hint")!;
    hint.hidden = false;
    hint.classList.remove("gone");
    document.getElementById("notes-btn")!.hidden = false;
  });
  // Every Sound label in turn, in the page's fullscreen state as it stands; each measure waits for the frame after next.
  const measure = (state: "off" | "on") =>
    page.evaluate(
      async ({ sounds, state }) => {
        const s = (window as any).story;
        const box = (e: Element) => {
          const r = e.getBoundingClientRect();
          return { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom };
        };
        const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const [FW, FH] = s.frame;
        const pm = document.getElementById("playmark")!;
        const hint = document.getElementById("hint")!;
        const inFrame = (e: Element) => {
          const cr = document.getElementById("frame")!.getBoundingClientRect();
          const r = e.getBoundingClientRect();
          return { x0: ((r.left - cr.left) / cr.width) * FW, y0: ((r.top - cr.top) / cr.height) * FH, x1: ((r.right - cr.left) / cr.width) * FW, y1: ((r.bottom - cr.top) / cr.height) * FH };
        };
        const mute = document.getElementById("mute")!;
        await settle();
        const fsLabel = document.getElementById("fullscreen")!.textContent!.trim();
        const rows = [];
        for (const sound of sounds) {
          mute.lastChild!.textContent = sound;
          await settle();
          const els = [...document.querySelectorAll(".chrome > *")].filter((e) => !(e as HTMLElement).hidden);
          const items = els.map((e) => ({ s: e.textContent!.trim(), ...box(e) }));
          const toggles = els.map((e) => ({ s: e.textContent!.trim(), ...inFrame(e) }));
          rows.push({ state, label: `${sound}, ${fsLabel}`, items, pause: inFrame(pm), hint: inFrame(hint), toggles, frame: box(document.getElementById("frame")!), play: box(document.querySelector(".play-frame")!) });
        }
        return { fsLabel, inFullscreen: !!document.fullscreenElement, rows };
      },
      { sounds: [...SOUND_LABELS], state },
    );
  const off = await measure("off");
  // Into fullscreen as a person would, by the toggle; out again as Esc does, with the window's size as it was. Each
  // waits for the browser's fullscreenchange, which the page answers, before measuring.
  await page.evaluate(() => {
    (window as any).__fsChanges = 0;
    document.addEventListener("fullscreenchange", () => (window as any).__fsChanges++);
  });
  const changes = (n: number) => page.waitForFunction((n) => (window as any).__fsChanges >= n, n, { timeout: 5000 }).catch(() => undefined);
  await page.click("#fullscreen");
  await changes(1);
  const on = await measure("on");
  await page.evaluate(() => document.exitFullscreen());
  await changes(2);
  const back = await measure("off");
  const seen = await page.evaluate(() => {
    const box = (e: Element) => {
      const r = e.getBoundingClientRect();
      return { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom };
    };
    const pm = document.getElementById("playmark")!;
    const hint = document.getElementById("hint")!;
    const tag = document.getElementById("sample")!;
    const marks = ["playing", "paused"].map((state) => {
      pm.dataset.state = state;
      return { state, pm: box(pm), hint: box(hint) };
    });
    const [FW, FH] = (window as any).story.frame;
    const shape = (document.getElementById("stage") as HTMLElement).dataset.shape ?? (FW > FH ? "wide" : "portrait");
    return { shape, tag: tag.hidden ? null : box(tag), marks };
  });
  await page.close();
  const rowViolations: string[] = [];
  const data = sample ? "sample" : "own recap";
  if (sample !== !!seen.tag) rowViolations.push(`${data}: the sample tag ${seen.tag ? "shows" : "is hidden"}`);
  for (const [m, want, inFs] of [[off, FULLSCREEN_LABELS.off, false], [on, FULLSCREEN_LABELS.on, true], [back, FULLSCREEN_LABELS.off, false]] as const)
    if (m.inFullscreen !== inFs || m.fsLabel !== want) rowViolations.push(`${data}: ${inFs ? "in" : "out of"} fullscreen the page ${m.inFullscreen ? "is" : "is not"} fullscreen and Fullscreen says ${JSON.stringify(m.fsLabel)}`);
  const rows = [...off.rows, ...on.rows];
  for (const { label, items } of rows) {
    const where = `${data}, ${label}`;
    items.forEach((a, i) => {
      if (seen.tag && meets(a, seen.tag)) rowViolations.push(`${where}: ${JSON.stringify(a.s)} over the sample tag`);
      for (const b of items.slice(i + 1)) if (meets(a, b)) rowViolations.push(`${where}: ${JSON.stringify(a.s)} over ${JSON.stringify(b.s)}`);
      if (a.x0 < v.inset || a.y0 < v.inset || a.x1 > v.width - v.inset || a.y1 > v.height - v.inset) rowViolations.push(`${where}: ${JSON.stringify(a.s)} off the safe area`);
    });
  }
  // Within a fullscreen state the frame keeps one place whatever Sound says; leaving fullscreen puts it back; and the
  // Play screen's frame lies on the story's in both.
  const gap = (p: Zone, q: Zone) => Math.max(Math.abs(p.x0 - q.x0), Math.abs(p.y0 - q.y0), Math.abs(p.x1 - q.x1), Math.abs(p.y1 - q.y1));
  for (const m of [off, on, back])
    for (const r of m.rows) {
      if (gap(r.frame, m.rows[0].frame) > 0.5) rowViolations.push(`${data}: the frame moves ${gap(r.frame, m.rows[0].frame).toFixed(1)} px when the row shows ${r.label} instead of ${m.rows[0].label}`);
      if (r.play.x1 - r.play.x0 <= 0) rowViolations.push(`${data}, ${r.label}: the Play screen does not show`);
      else if (gap(r.play, r.frame) > 0.5) rowViolations.push(`${data}, ${r.label}: the Play screen's frame lies ${gap(r.play, r.frame).toFixed(1)} px off the story's`);
    }
  if (gap(back.rows[0].frame, off.rows[0].frame) > 0.5) rowViolations.push(`${data}: after fullscreen the frame stays ${gap(back.rows[0].frame, off.rows[0].frame).toFixed(1)} px from where it was`);
  for (const m of seen.marks) if (meets(m.pm, m.hint)) rowViolations.push(`${data}: the pause mark, ${m.state}, under the startup hint`);
  return { shape: seen.shape, zones: rows.map((r) => ({ pause: r.pause, hint: r.hint, toggles: r.toggles })), row: rowViolations };
}

const browser = await launch();
const violations: string[] = [];
let checkedMoments = 0;
let checkedBoxes = 0;
try {
  // 1. Every frame on its own.
  const byShape: Record<string, { name: string; moments: Moment[] }[]> = { wide: [], portrait: [] };
  const jobs = [...cases.flatMap((c) => (["wide", "portrait"] as const).map((shape) => ({ ...c, shape })))];
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        const page = await open(browser, `paused=1&nosound=1&frame=${job.shape}`, job.recap, job.shape === "wide" ? { width: 960, height: 540 } : { width: 540, height: 960 }, job.globals);
        try {
          const { frame, moments: ms } = await moments(page);
          const [FW, FH] = frame;
          byShape[job.shape].push({ name: job.name, moments: ms });
          for (const m of ms) {
            checkedMoments++;
            checkedBoxes += m.boxes.length;
            const where = `${job.name} ${job.shape} ${m.beat}@${m.ms}`;
            for (const b of m.boxes) if (b.a > 0.25 && (b.x0 < MARGIN || b.x1 > FW - MARGIN || b.y0 < 0 || b.y1 > FH)) violations.push(`${where}: off the frame ${JSON.stringify(b.s)}`);
            if (m.beat === "card") {
              for (const b of m.boxes.filter((b) => b.a > 0.25)) {
                if (b.s.endsWith("…")) violations.push(`${where}: clipped end-card line ${JSON.stringify(b.s)}`);
                if (job.shape === "wide" && b.s.startsWith("while you were away") && b.x1 > 140 + 700 + 1) violations.push(`${where}: brand past column (${Math.round(b.x1)} > 840) ${JSON.stringify(b.s)}`);
              }
            }
            // A scene's note stands centred on its column, and on portrait at least NOTE_EDGE in from each side.
            for (const b of m.boxes.filter((b) => b.note && b.a > 0.25)) {
              if (Math.abs((b.x0 + b.x1) / 2 - COLUMN[job.shape]) > 3) violations.push(`${where}: note off its column's centre ${JSON.stringify(b.s)}`);
              if (job.shape === "portrait" && (b.x0 < NOTE_EDGE || b.x1 > FW - NOTE_EDGE)) violations.push(`${where}: note within ${NOTE_EDGE} px of the frame's side ${JSON.stringify(b.s)}`);
            }
            const seen = m.boxes.filter((b) => b.a > 0.25);
            for (let i = 0; i < seen.length; i++)
              for (let j = i + 1; j < seen.length; j++) if (meets(seen[i], seen[j], 4, 6)) violations.push(`${where}: ${JSON.stringify(seen[i].s)} over ${JSON.stringify(seen[j].s)}`);
          }
        } finally {
          await page.close();
        }
      }
    }),
  );
  // 2. The page's controls, as each viewport places them.
  let zoneChecks = 0;
  const reach: Record<string, { pause: Zone; hint: Zone }> = {};
  const grow = (a: Zone | undefined, b: Zone): Zone => (a ? { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) } : b);
  for (const v of VIEWPORTS) {
    const [own, onSample] = [await zones(browser, v, false), await zones(browser, v, true)];
    const placed = [...own.zones, ...onSample.zones];
    for (const z of placed) reach[own.shape] = { pause: grow(reach[own.shape]?.pause, z.pause), hint: grow(reach[own.shape]?.hint, z.hint) };
    const size = `${v.width}x${v.height}${v.inset ? ` inset ${v.inset}` : ""}`;
    for (const r of [...own.row, ...onSample.row]) violations.push(`${size} controls, ${r}`);
    for (const c of byShape[own.shape] ?? [])
      for (const m of c.moments)
        for (const b of m.boxes)
          for (const z of placed) {
            zoneChecks++;
            if (meets(b, z.pause)) violations.push(`${size} ${c.name} ${m.beat}@${m.ms}: ${JSON.stringify(b.s)} under the Paused control`);
            if (m.ms < HINT_UNTIL_MS && meets(b, z.hint)) violations.push(`${size} ${c.name} ${m.beat}@${m.ms}: ${JSON.stringify(b.s)} under the startup hint`);
            for (const t of z.toggles) if (meets(b, t)) violations.push(`${size} ${c.name} ${m.beat}@${m.ms}: ${JSON.stringify(b.s)} under the ${JSON.stringify(t.s)} toggle`);
          }
  }
  const r = (z: Zone) => `x ${Math.round(z.x0)}–${Math.round(z.x1)}, y ${Math.round(z.y0)}–${Math.round(z.y1)}`;
  for (const [shape, z] of Object.entries(reach)) console.log(`layout: on the ${shape} stage the Paused control reaches ${r(z.pause)} and the hint ${r(z.hint)}`);
  const unique = [...new Set(violations)];
  const shown = args.includes("--all") ? unique.length : 200;
  for (const v of unique.slice(0, shown)) console.log(`VIOLATION ${v}`);
  if (unique.length > shown) console.log(`… and ${unique.length - shown} more`);
  console.log(`layout: ${cases.length / 2} fixtures, with the rules' notes and the longest, × 2 shapes, ${checkedMoments} moments, ${checkedBoxes} word boxes; ${VIEWPORTS.length} viewports, ${zoneChecks} box checks against the Paused control, hint and toggles; ${unique.length} violations`);
  process.exitCode = unique.length ? 1 : 0;
} finally {
  await browser.close();
}
