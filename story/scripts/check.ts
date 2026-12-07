import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { resolve } from "node:path";
import { edgeRecaps, sampleRecap } from "../../fixtures/gen";
import { buildFigure } from "../src/fleet";
import { launch, openStory } from "./browser";
import { blooms } from "./bloom.mjs";
import { newTools, scriptedFleet } from "./engine-fields";
import { CONTROL } from "../src/column";
import { contradictions, saidIn } from "../../share-link/shared/claims.mjs";
import { agentLinesOf, syntheticInsights } from "./insights-fixture";
import { NOTE_SCENES, synthesize } from "../../share-link/shared/synthesis.mjs";
import { yearRecaps } from "./year-fixtures";

/**
 * Plays recaps and checks every beat twice: no page error, no network request, no blank frame,
 * no non-finite point, no NaN or undefined in drawn text, no text off the frame, no tiny type,
 * no two strings on top of each other, no two lines that contradict each other (share-link/shared/claims.mjs), no mark on the
 * type layer but text, exactly one bloom peak per scene (none or one in reduced motion),
 * no honesty line (coverage, estimate, how a count was made) under 30 px or alpha 0.75 and no axis label under
 * 26 px or alpha 0.6 once its beat has settled, and two different fleets never share a mark. A blank frame also says
 * whether the story's WebGL context was lost, what the page lost, replaced or gave up and when, and the renderer;
 * a loss the story drew past is a note, not a failure.
 *
 * Every case runs at both of the stage's shapes, portrait 1080 × 1920 and wide 1920 × 1080, and every beat is checked
 * early, at 15%, as well as at 55% and 92%. Cases named `+notes` play
 * with synthetic notes from the smarter mode (insights-fixture.ts), and each note, scene line, tagline or drawer entry,
 * is held to the scenes and to the recap as an agent's line.
 *
 *   bun scripts/check.ts                 every generated recap, then the sample hidden and with reduced motion
 *   bun scripts/check.ts --only=name     one of them
 *   bun scripts/check.ts --shape=wide    one shape
 *   bun scripts/check.ts --real          ~/.cache/agent-wrapped/recap.v1.json; prints counts and lengths only
 */
const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith("--only="))?.slice(7);
const real = args.includes("--real");
const shots = args.includes("--shots");
const MAX_JOBS = 8;
const jobsArg = args.find((a) => a.startsWith("--jobs="))?.slice(7);
let jobs = Math.min(4, Math.max(1, availableParallelism()));
if (jobsArg !== undefined) {
  if (!/^[1-9]\d*$/.test(jobsArg)) throw new Error(`invalid --jobs=${jobsArg} (expected a positive integer)`);
  jobs = Math.min(MAX_JOBS, Number(jobsArg));
}
const shardArg = args.find((a) => a.startsWith("--shard="))?.slice(8);
let shardIndex = 0;
let shardTotal = 1;
if (shardArg) {
  const m = /^(\d+)\/(\d+)$/.exec(shardArg);
  if (!m) throw new Error(`invalid --shard=${shardArg} (expected K/N, 1-indexed)`);
  shardIndex = Number(m[1]) - 1;
  shardTotal = Number(m[2]);
  if (shardTotal < 1 || shardIndex < 0 || shardIndex >= shardTotal) throw new Error(`invalid --shard=${shardArg}`);
}
const realFile = resolve(homedir(), ".cache/agent-wrapped/recap.v1.json");
const realOut = resolve(homedir(), ".cache/agent-wrapped/story-real");
const shapes = (args.find((a) => a.startsWith("--shape="))?.slice(8) ?? "portrait,wide").split(",");

const allEdges = real ? [] : edgeRecaps();
const baseSample = real ? null : sampleRecap();
const allYears = real ? [] : yearRecaps();

/**
 * The busiest day past the 500 drawn, with no session's parent on record (so no moons, and Two voices on the lanes) and
 * agent work since a later day: the lanes' longest text on the wide stage.
 */
function cappedNoMoons() {
  const r = allEdges.find((c) => c.name === "fleet-500")!.recap as any;
  const sessions = r.fleet.peakDay.sessions.map((x: any) => ({ ...x, parent: undefined, kind: "session" }));
  return { ...r, coverage: { ...r.coverage, partial: true }, voices: { person: 2000, agent: 1500, uncertain: 300, appRecordShare: 0.2 }, fleet: { ...r.fleet, deepestDelegation: 1, peakDay: { ...r.fleet.peakDay, total: 2340, startedByPerson: 104, startedByAgents: 2236, sessions } } };
}
/** Agents started four of the busiest day's sessions and left no parent on record, so the lanes say so and no moons follow. */
function unlinkedAgents() {
  const r = allEdges.find((c) => c.name === "no-moons")!.recap as any;
  const sessions = r.fleet.peakDay.sessions.map((x: any) => ([10, 11, 12, 13].includes(x.id) ? { ...x, startedBy: "agent", decidedBy: "rules" } : x));
  return { ...r, fleet: { ...r.fleet, peakDay: { ...r.fleet.peakDay, startedByAgents: 4, startedByPerson: r.fleet.peakDay.total - 4, sessions } }, totals: { ...r.totals, agentStartedSessions: 41 } };
}
/** Every tool lost its older records: the sky's longest records line. */
function fourToolsLost() {
  const r = baseSample as any;
  const sources = ["claude-code", "codex", "pi", "t3"].map((id, k) => ({ id, homes: 1, sessions: 40, promptsFrom: "2026-01-05", sessionsFrom: `2026-0${k + 5}-1${k}`, lastActivity: "2026-11-23" }));
  return { ...r, sources, coverage: { ...r.coverage, partial: true } };
}

/** A variant replays another case's recap with something changed, so it shares that recap's mark. */
type Case = { name: string; recap: unknown; query: string; notes?: boolean; variant?: boolean };
const NOTED = ["light-ten", "zero-alone", "prompts-only", "one-at-a-time", "no-trust", "interruptions-only", "fleet-500", "long-names", "voices-under-5", "night-owl"];
let cases: Case[];
if (real) {
  const recap = JSON.parse(readFileSync(realFile, "utf8"));
  cases = [
    { name: "real", recap, query: "paused=1&nosound=1" },
    { name: "real-hidden", recap, query: "paused=1&nosound=1&hide=1" },
    { name: "real-rm", recap, query: "paused=1&nosound=1&rm=1" },
  ];
} else {
  const capped = cappedNoMoons();
  const unlinked = unlinkedAgents();
  const scripted = scriptedFleet(allEdges.find((c) => c.name === "fleet-500")!.recap);
  const renamed = newTools(baseSample);
  cases = [
    ...allEdges.map((c) => ({ ...c, query: "paused=1&nosound=1" })),
    ...allYears.map(({ name, recap }) => ({ name, recap, query: "paused=1&nosound=1" })),
    { name: "year-climbing-rm", recap: allYears[0].recap, query: "paused=1&nosound=1&rm=1" },
    { name: "sample", recap: baseSample, query: "paused=1&nosound=1" },
    { name: "sample-hidden", recap: baseSample, query: "paused=1&nosound=1&hide=1" },
    { name: "sample-rm", recap: baseSample, query: "paused=1&nosound=1&rm=1" },
    { name: "light-ten-rm", recap: allEdges.find((c) => c.name === "light-ten")!.recap, query: "paused=1&nosound=1&rm=1" },
    { name: "sample+notes", recap: baseSample, query: "paused=1&nosound=1", notes: true },
    {
      name: "long-evidence",
      recap: { ...(baseSample as any), archetype: { ...(baseSample as any).archetype, evidence: [{ label: "Model families", value: "claude, codex, gemini, gpt, llama, mistral, qwen, deepseek and grok" }, { label: "Sources in steady use", value: "Claude Code, Codex and T3 Code" }, { label: "Most at once", value: "21" }] } },
      query: "paused=1&nosound=1",
      variant: true,
    },
    { name: "sample-hidden+notes", recap: baseSample, query: "paused=1&nosound=1&hide=1", notes: true },
    { name: "capped-no-moons-partial", recap: capped, query: "paused=1&nosound=1", variant: true },
    { name: "capped-no-moons-partial+notes", recap: capped, query: "paused=1&nosound=1", notes: true },
    { name: "four-tools-lost+notes", recap: fourToolsLost(), query: "paused=1&nosound=1", notes: true },
    { name: "unlinked-agents", recap: unlinked, query: "paused=1&nosound=1", variant: true },
    { name: "unlinked-agents+notes", recap: unlinked, query: "paused=1&nosound=1", notes: true },
    // The engine's coming fields (scripts/engine-fields.ts): scripted runs on the peak day and in the year, and tools with new names.
    { name: "scripted-fleet", recap: scripted, query: "paused=1&nosound=1", variant: true },
    { name: "scripted-fleet+notes", recap: scripted, query: "paused=1&nosound=1", notes: true },
    { name: "new-tools", recap: renamed, query: "paused=1&nosound=1", variant: true },
    { name: "new-tools+notes", recap: renamed, query: "paused=1&nosound=1", notes: true },
    ...allEdges
      .filter((c) => NOTED.includes(c.name))
      .map((c) => ({ name: `${c.name}+notes`, recap: c.recap, query: "paused=1&nosound=1", notes: true })),
  ].filter((c) => !only || c.name === only);
}
const allCases = cases.flatMap((c) => shapes.map((shape) => ({ ...c, name: shape === "portrait" ? c.name : `${c.name}@${shape}`, query: `${c.query}&frame=${shape}` })));
const isMarkUniqueCase = (c: Case) => !real && !c.name.includes("-hidden") && !c.name.endsWith("-rm") && !c.name.includes("@") && !c.notes && !c.variant;
// Check cross-case mark uniqueness against all base cases even when sharded so no twin pair can be split across shards.
const globalMarks = new Map<string, string>();
const markTwins = new Map<string, string>();
const expectedMarks = new Map<string, string>();
if (shardTotal > 1) {
  for (const c of allCases) {
    if (!isMarkUniqueCase(c)) continue;
    const sig = buildFigure(c.recap as never).signature;
    expectedMarks.set(c.name, sig);
    const twin = globalMarks.get(sig);
    if (twin) markTwins.set(c.name, twin);
    globalMarks.set(sig, c.name);
  }
}
const shardOf = (i: number) => (shapes.length === 2 ? ((i >> 1) + (i & 1)) % shardTotal : i % shardTotal);
cases = shardTotal > 1 ? allCases.filter((_, i) => shardOf(i) === shardIndex) : allCases;

type Outcome =
  | { started: false; line: string }
  | { started: true; c: Case; all: string[]; res: { n: number; duration: number; from: string; msPerFrame: number; beats: string; mark: string; blank: number; webgl: string; frames: { id: string; url: string }[] } };

const browser = await launch(args.includes("--headed"));
let failures = 0;
const marks = new Map<string, string>();
const outcomes: Outcome[] = new Array(cases.length);
try {
  let nextIdx = 0;
  const runWorker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= cases.length) return;
      const c = cases[idx];
      const insights = c.notes ? syntheticInsights(c.recap, `synthetic-${c.name}`) : null;
      const globals = insights ? { __insights: { state: "ready", data: insights }, __recapIdentity: { hash: insights.recap.hash } } : {};
      const page = await openStory(browser, c.query, c.recap, c.query.includes("frame=wide") ? { width: 960, height: 540 } : { width: 540, height: 960 }, 1, globals).catch((e) => {
        outcomes[idx] = { started: false, line: `${c.name}: did not start (${real ? "error" : (e as Error).message})` };
        return null;
      });
      if (!page) continue;
      try {
        const res = await page.evaluate(
          ({ redact, grab, control }) => {
            const s = (window as any).story;
            s.audit.on = true;
            const [FW, FH] = s.frame;
            const small = document.createElement("canvas");
            /** A quarter of the frame: at a tenth, a light year's few small stars average away into a frame that looks blank. */
            small.width = FW / 4;
            small.height = FH / 4;
            const sctx = small.getContext("2d", { willReadFrequently: true })!;
            const issues: string[] = [];
            const frames: { id: string; url: string }[] = [];
            const show = (str: string) => (redact ? `[${str.length} chars]` : JSON.stringify(str));
            const lost = () => (s.canvas.getContext("webgl2") as WebGL2RenderingContext).isContextLost();
            const rendererOf = (g: WebGL2RenderingContext | null) => {
              if (!g || g.isContextLost()) return null;
              const info = g.getExtension("WEBGL_debug_renderer_info");
              return JSON.stringify(String(g.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : g.RENDERER)));
            };
            let blank = 0;
            const t0 = performance.now();
            let renders = 0;
            const texts: { draws: { s: string }[]; wraps: { whole: string; lines: string[] }[] }[] = [];
            for (const b of s.beats) {
              for (const f of [0.15, 0.55, 0.92]) {
                const t = Math.round(b.start + (b.end - b.start) * f);
                s.renderAt(t);
                renders++;
                const where = `${b.id}@${t}`;
                const bad = s.badPoints();
                if (bad) issues.push(`${where}: ${bad} non-finite point values`);
                sctx.drawImage(s.canvas, 0, 0, small.width, small.height);
                const px = sctx.getImageData(0, 0, small.width, small.height).data;
                let lit = 0;
                for (let k = 0; k < px.length; k += 4) if (px[k] + px[k + 1] + px[k + 2] > 150) lit++;
                if (lit < 25) {
                  blank++;
                  issues.push(`${where}: nearly blank (${lit} lit px, WebGL context ${lost() ? "lost" : "live"})`);
                }
                const marks: string[] = s.marksDrawn();
                if (marks.length) issues.push(`${where}: drew ${[...new Set(marks)].join(", ")} on the type layer; text is the only mark that is not a star`);
                const draws = s.audit.draws.filter((x: any) => x.a > 0.05);
                texts.push({ draws: draws.map((x: any) => ({ s: x.s })), wraps: (s.audit.wraps ?? []).map((w: any) => ({ whole: w.whole, lines: [...w.lines] })) });
                for (const x of draws) {
                  if (/NaN|undefined|Infinity|null|\[object/.test(x.s)) issues.push(`${where}: bad value ${show(x.s)}`);
                  if (x.s.includes("--")) issues.push(`${where}: "--" drawn in Jost reads as one dash ${show(x.s)}`);
                  if (x.x0 < 14 || x.x1 > FW - 14 || x.y0 < 0 || x.y1 > FH) issues.push(`${where}: off frame ${show(x.s)} x ${Math.round(x.x0)}..${Math.round(x.x1)} y ${Math.round(x.y0)}..${Math.round(x.y1)}`);
                  if (x.y1 - x.y0 < 17) issues.push(`${where}: tiny type ${show(x.s)}`);
                }
                for (let i = 0; i < draws.length; i++)
                  for (let j = i + 1; j < draws.length; j++) {
                    const p = draws[i];
                    const q = draws[j];
                    if (p.a < 0.25 || q.a < 0.25) continue;
                    const w = Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0);
                    const h = Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0);
                    if (w > 4 && h > 6) issues.push(`${where}: overlap ${show(p.s)} / ${show(q.s)}`);
                  }
                if (grab && f === 0.92) frames.push({ id: `${String(t).padStart(5, "0")}-${b.id}`, url: s.canvas.toDataURL("image/jpeg", 0.85) });
              }
              const settled = Math.round(b.end - 420);
              s.auditTextAt(settled);
              for (const x of s.audit.draws) {
                const size = x.y1 - x.y0;
                const honest = /agent work since|time alone since|interruptions since|^An estimate|^Counted from|^Corrections need the smarter mode|^Corrections: an estimate|^Corrections estimated|sessions shown\.$|records before .* are gone|no longer on disk|still cover/i.test(x.s);
                const axis = (/^\d{2}:\d{2}$/.test(x.s) && size < 60) || /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|[JFMASOND]|you|your agents|midnight to 6 a\.m\.)$/.test(x.s);
                if (honest && (size < 29.5 || x.a < 0.75)) issues.push(`${b.id}@${settled}: faint honesty line ${show(x.s)} ${Math.round(size)} px, alpha ${x.a.toFixed(2)}`);
                if (axis && (size < 25.5 || x.a < 0.6)) issues.push(`${b.id}@${settled}: faint axis label ${show(x.s)} ${Math.round(size)} px, alpha ${x.a.toFixed(2)}`);
                // The page's pause control covers this corner on the narrowest phones (src/column.ts, CONTROL).
                const corner = control[FW > FH ? "wide" : "portrait"];
                if (x.a > 0.05 && x.x0 < corner.x && x.y1 > corner.y) issues.push(`${b.id}@${settled}: under the pause control on a phone ${show(x.s)} x ${Math.round(x.x0)} y ${Math.round(x.y1)}`);
              }
            }
            const msPerFrame = (performance.now() - t0) / renders;
            const light = s.scenes.map((sc: { id: string; startMs: number; endMs: number }) => {
              const exposures: number[] = [];
              for (let t = sc.startMs; t < sc.endMs; t += 10) exposures.push(s.lightAt(t).exposure);
              return { id: sc.id, exposures };
            });
            const events: string[] = (window as any).__glEvents ?? [];
            let webgl = "";
            if (blank || events.length) {
              const renderer = rendererOf(s.canvas.getContext("webgl2"));
              const fresh = renderer ? null : document.createElement("canvas").getContext("webgl2");
              const now = renderer ?? (fresh ? `${rendererOf(fresh)} (a new context's; the story's is lost)` : "unknown: a new WebGL2 context failed too");
              fresh?.getExtension("WEBGL_lose_context")?.loseContext();
              webgl = `WebGL: the story's context is ${lost() ? "lost" : "live"} after the checks; ${events.length ? events.join(", ") : "nothing lost since the page opened"}; renderer ${now}`;
            }
            /** What the text version says that no frame draws (`Told.more`): held to the recap like every drawn line. */
            const more: string[] = s.beats.flatMap((_: unknown, bi: number) => s.more(bi));
            const drawer = [...document.querySelectorAll("#notes-list .notes-item")].flatMap((e) => [e.querySelector("h3")?.firstChild?.textContent ?? "", ...[...e.querySelectorAll("p")].map((p) => p.textContent ?? "")]);
            return { issues: [...new Set(issues)], light, drawer, more, blank, webgl, texts, frames, msPerFrame, n: s.pointCount, duration: s.durationMs, beats: s.beats.map((b: any) => b.id).join(","), mark: s.markSignature, from: s.markFrom };
          },
          { redact: real, grab: real || shots, control: CONTROL },
        );
        // The thread's lines, the rules' and an agent's alike, are free text: each is read by the agent-note rules.
        const syn = synthesize(c.recap);
        const rules = [...NOTE_SCENES.flatMap((scene) => [syn.notes[scene]?.text, syn.notes[scene]?.safe]), ...syn.portrait].filter((x): x is string => !!x);
        const agent = [...(insights ? agentLinesOf(insights) : []), ...res.drawer, ...rules];
        const said = contradictions([...res.texts.flatMap((f) => saidIn(f.draws, f.wraps)), ...res.more, ...res.drawer], c.recap, { agent }).map((x) => (real ? `contradiction (${x.split(":")[0]})` : `contradiction: ${x}`));
        const rm = /(^|&)rm=1/.test(c.query);
        for (const sc of res.light) {
          const peaks = blooms(sc.exposures);
          if (rm ? peaks > 1 : peaks !== 1) res.issues.push(`${sc.id}: ${peaks} bloom peaks; a scene has exactly one${rm ? ", or none in reduced motion" : ""}`);
        }
        const all = [...(res.blank ? [res.webgl] : []), ...page.errLog.map((e) => (real ? "page error" : e)), ...page.netLog.map(() => "network request"), ...res.issues, ...said];
        outcomes[idx] = { started: true, c, all, res };
      } finally {
        await page.close().catch(() => {});
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, Math.max(1, cases.length)) }, () => runWorker()));
} finally {
  await browser.close();
}

for (const out of outcomes) {
  if (!out.started) {
    failures++;
    console.log(out.line);
    continue;
  }
  const { c, all, res } = out;
  if (isMarkUniqueCase(c)) {
    if (shardTotal > 1) {
      if (res.mark !== expectedMarks.get(c.name)) all.push(`mark ${res.mark} differs from expected ${expectedMarks.get(c.name)}`);
      const twin = markTwins.get(c.name);
      if (twin) all.push(`mark identical to ${twin}`);
    } else {
      const twin = marks.get(res.mark);
      if (twin) all.push(`mark identical to ${twin}`);
      marks.set(res.mark, c.name);
    }
  }
  if (all.length) failures++;
  console.log(`${c.name}: ${all.length ? `${all.length} issues` : "clean"}  (${res.n} points, ${(res.duration / 1000).toFixed(1)} s, mark from ${res.from}, ${res.msPerFrame.toFixed(1)} ms per checked frame${real ? "" : `; ${res.beats}`})`);
  for (const x of all.slice(0, 30)) console.log(`   ${x}`);
  if (!res.blank && res.webgl) console.log(`   note, every frame lit: ${res.webgl}`);
  if (res.frames.length) {
    const dir = real ? resolve(realOut, c.name) : resolve(import.meta.dir, "../shots/check", c.name);
    mkdirSync(dir, { recursive: true });
    for (const f of res.frames) writeFileSync(resolve(dir, `${f.id}.jpg`), Buffer.from(f.url.split(",")[1], "base64"));
  }
}
console.log(`${cases.length - failures}/${cases.length} clean${shardTotal > 1 ? ` (shard ${shardIndex + 1}/${shardTotal})` : ""}`);
process.exitCode = failures ? 1 : 0;
