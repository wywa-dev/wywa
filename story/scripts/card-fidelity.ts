/**
 * Compares the browser page's rendered Wide (1200 × 675), Feed (1080 × 1350) and Story (1080 × 1920)
 * Night cards against `render-native`'s `wywo-render cards` across a matrix of synthetic recaps.
 *
 *   bun scripts/card-fidelity.ts [PATH_TO_WYWO_RENDER]
 *
 * Checks exact PNG dimensions, Hide-personal-text invariance and leak freedom (including a poisoned unknown-archetype
 * drop fixture), synchronous per-element x/y layout coordinates against `render-native/src/card.rs`, bounds and
 * zero glyph-ink overlaps, and tight SSIM bounds on both the typography panel and full image.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CARD_SHAPES, CARD_SPECS, type CardShape } from "../src/card";
import { launch, openStory } from "./browser";

/**
 * Tight image-difference bounds between WebGL + Canvas2D (browser) and tiny-skia + rustybuzz (render-native).
 * Both renderers share `look/constellation.json`, `Jost Variable` and exact `card.rs` coordinates, but differ in
 * font hinting/antialiasing and additive bloom/dither implementation (~3-6% SSIM delta). A 0.90 floor catches
 * weight, size or colour drift while the synchronous x/y element audit catches any positional or copy drift.
 */
const WORDS_SSIM_MIN = 0.9;
const FULL_SSIM_MIN = 0.9;

const WORDS_CROP: Record<CardShape, string> = {
  wide: "crop=600:675:580:0,format=gray",
  feed: "crop=1080:710:0:640,format=gray",
  story: "crop=1080:930:0:980,format=gray",
};

type ExpectedDraw = { text: string; x: number; y: number; align: "left" | "center" };

interface FixtureCase {
  name: string;
  recap: any;
  forbidden: string[];
  expected: Record<CardShape, ExpectedDraw[]>;
}

function makeExpected(opts: {
  name: string;
  tag: string;
  stats: [string, string][];
  cover?: string;
  brand: string;
}): Record<CardShape, ExpectedDraw[]> {
  const wideStats: ExpectedDraw[] = opts.stats.flatMap(([num, label], i) => [
    { text: num, x: 600 + i * 285, y: 330, align: "left" },
    { text: label, x: 600 + i * 285, y: 366, align: "left" },
  ]);
  const tallStats = (numsY: number): ExpectedDraw[] =>
    opts.stats.flatMap(([num, label], i) => {
      const cx = opts.stats.length === 1 ? 540 : i === 0 ? 300 : 780;
      return [
        { text: num, x: cx, y: numsY, align: "center" },
        { text: label, x: cx, y: numsY + 56, align: "center" },
      ];
    });
  const wide: ExpectedDraw[] = [
    { text: opts.name, x: 600, y: 120, align: "left" },
    ...(opts.tag ? [{ text: opts.tag, x: 600, y: 160, align: "left" as const }] : []),
    ...wideStats,
    ...(opts.cover ? [{ text: opts.cover, x: 600, y: 404, align: "left" as const }] : []),
    { text: opts.brand, x: 600, y: 516, align: "left" },
    { text: "npx wywa", x: 600 + 46 * 0.62, y: 600, align: "left" },
  ];
  const feed: ExpectedDraw[] = [
    { text: opts.name, x: 540, y: 715, align: "center" },
    ...(opts.tag ? [{ text: opts.tag, x: 540, y: 769, align: "center" as const }] : []),
    ...tallStats(960),
    ...(opts.cover ? [{ text: opts.cover, x: 540, y: 1062, align: "center" as const }] : []),
    { text: opts.brand, x: 540, y: 1190, align: "center" },
    { text: "npx wywa", x: 540, y: 1294, align: "center" },
  ];
  const story: ExpectedDraw[] = [
    { text: opts.name, x: 540, y: 1065, align: "center" },
    ...(opts.tag ? [{ text: opts.tag, x: 540, y: 1129, align: "center" as const }] : []),
    ...tallStats(1390),
    ...(opts.cover ? [{ text: opts.cover, x: 540, y: 1508, align: "center" as const }] : []),
    { text: opts.brand, x: 540, y: 1690, align: "center" },
    { text: "npx wywa", x: 540, y: 1826, align: "center" },
  ];
  return { wide, feed, story };
}

function ssim(a: string, b: string, filter?: string): number {
  const lavfi = filter ? `[0]${filter}[x];[1]${filter}[y];[x][y]ssim` : "[0][1]ssim";
  const r = spawnSync("ffmpeg", ["-v", "info", "-i", a, "-i", b, "-lavfi", lavfi, "-f", "null", "-"], { encoding: "utf8" });
  const m = /All:([\d.]+)/.exec(r.stderr ?? "");
  return m ? Number(m[1]) : 0;
}

function pngSize(buf: Buffer): [number, number] {
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

const repo = resolve(import.meta.dir, "../..");
const samplePath = join(repo, "fixtures/recap.sample.json");
const sample = JSON.parse(readFileSync(samplePath, "utf8"));
const sampleProjects = [...new Set((sample.projects ?? []).map((p: { label?: string }) => p.label))].filter((l): l is string => typeof l === "string" && l.length >= 3);

const clone = (r: any) => JSON.parse(JSON.stringify(r));

const cases: FixtureCase[] = [
  {
    name: "sample",
    recap: clone(sample),
    forbidden: sampleProjects,
    expected: makeExpected({
      name: "The Conductor",
      tag: "You kept a whole section playing at once.",
      stats: [
        ["188", "hours without you"],
        ["21", "agents at once"],
      ],
      cover: "agent work since 8 Oct",
      brand: "while you were away · 2026",
    }),
  },
  {
    name: "moreTypical",
    recap: (() => {
      const r = clone(sample);
      r.totals.prompts = 7_654_321;
      r.agentWork.minutes = 180_000;
      r.agentWork.minutesAlone = 0;
      r.fleet.peakParallel.sessions = 1;
      return r;
    })(),
    forbidden: sampleProjects,
    expected: makeExpected({
      name: "The Conductor",
      tag: "You kept a whole section playing at once.",
      stats: [
        ["7,654,321", "prompts you sent"],
        ["3,000", "hours your agents worked"],
      ],
      cover: "agent work since 8 Oct",
      brand: "while you were away · 2026",
    }),
  },
  {
    name: "large",
    recap: (() => {
      const r = clone(sample);
      r.agentWork.minutes = 999_999_999_999_999;
      r.agentWork.minutesAlone = 882_345_678_901_234;
      r.fleet.peakParallel.sessions = 712_345_678_901_234;
      return r;
    })(),
    forbidden: sampleProjects,
    expected: makeExpected({
      name: "The Conductor",
      tag: "You kept a whole section playing at once.",
      stats: [
        ["14,705,761,315,021", "hours without you"],
        ["712,345,678,901,234", "agents at once"],
      ],
      cover: "agent work since 8 Oct",
      brand: "while you were away · 2026",
    }),
  },
  {
    name: "poison",
    recap: (() => {
      const r = clone(sample);
      const marker = "MOONLIT ORCHARD";
      r.coverage.agentWorkFrom = "2026-MOONLIT-ORCHARD";
      r.agentWork.longestRun.projectLabel = marker;
      r.projects = (r.projects ?? []).map((p: any) => ({ ...p, label: marker }));
      r.archetype.id = "moonlit-orchard";
      r.archetype.evidence = [{ label: marker, value: marker }];
      return r;
    })(),
    forbidden: ["moonlit", "orchard"],
    expected: makeExpected({
      name: "Your constellation",
      tag: "258 active days · 412 sessions",
      stats: [
        ["188", "hours without you"],
        ["21", "agents at once"],
      ],
      brand: "while you were away · 2026",
    }),
  },
  {
    name: "long",
    recap: (() => {
      const r = clone(sample);
      r.archetype.id = "the-impossibly-verbose-constellation-title-written-for-this-synthetic-test";
      r.archetype.evidence = [
        {
          label: "Synthetic tagline",
          value: "A long tagline built to force the text fitter to work across both tall cards and wide.",
        },
      ];
      return r;
    })(),
    forbidden: ["impossibly", "verbose", "synthetic tagline", ...sampleProjects],
    expected: makeExpected({
      name: "Your constellation",
      tag: "258 active days · 412 sessions",
      stats: [
        ["188", "hours without you"],
        ["21", "agents at once"],
      ],
      cover: "agent work since 8 Oct",
      brand: "while you were away · 2026",
    }),
  },
  {
    name: "single",
    recap: (() => {
      const r = clone(sample);
      r.period = { from: "2026-10-08", to: "2026-10-08", firstActivity: "2026-10-08", lastActivity: "2026-10-08" };
      r.coverage.partial = false;
      r.totals.prompts = 1;
      r.totals.sessions = 0;
      r.totals.activeDays = 1;
      r.agentWork.minutes = 0;
      r.agentWork.minutesAlone = 0;
      r.agentWork.byDay = [{ minutes: 0, minutesAlone: 0 }];
      r.rhythm.promptsByDay = [{ date: "2026-10-08", prompts: 1 }];
      r.fleet.peakParallel.sessions = 0;
      r.archetype.id = "open-sky";
      return r;
    })(),
    forbidden: sampleProjects,
    expected: makeExpected({
      name: "The Open Sky",
      tag: "Plenty of room left for your agents.",
      stats: [["1", "prompt you sent"]],
      brand: "while you were away · 8 Oct 2026",
    }),
  },
  {
    name: "noCover",
    recap: (() => {
      const r = clone(sample);
      r.coverage.partial = false;
      return r;
    })(),
    forbidden: sampleProjects,
    expected: makeExpected({
      name: "The Conductor",
      tag: "You kept a whole section playing at once.",
      stats: [
        ["188", "hours without you"],
        ["21", "agents at once"],
      ],
      brand: "while you were away · 2026",
    }),
  },
  {
    name: "invalid",
    recap: (() => {
      const r = clone(sample);
      r.period = { from: "2026-10-08", to: "2026-10-08", firstActivity: "2026-10-08", lastActivity: "2026-10-08" };
      r.coverage.partial = true;
      r.coverage.agentWorkFrom = "2026-02-31";
      r.totals.activeDays = 258;
      r.totals.sessions = 412;
      r.fleet.peakParallel.at = "2026-10-08TCEDAR:15";
      r.archetype.id = "unknown-archetype";
      r.archetype.evidence = [{ label: "Secret", value: "CEDAR HARBOR" }];
      return r;
    })(),
    forbidden: ["cedar", "harbor", "258 active days", "agent work since", "unknown-archetype", ...sampleProjects],
    expected: makeExpected({
      name: "Your constellation",
      tag: "412 sessions",
      stats: [
        ["188", "hours without you"],
        ["21", "agents at once"],
      ],
      brand: "while you were away · 8 Oct 2026",
    }),
  },
];

let renderBin = process.argv[2] ?? process.env.WYWO_RENDER_BIN ?? "";
if (!renderBin) {
  const target = join(homedir(), ".cache/agent-wrapped/target-card-fidelity");
  renderBin = join(target, "release/wywo-render");
  if (!existsSync(renderBin)) {
    const built = spawnSync("cargo", ["build", "--release", "--locked", "--bin", "wywo-render"], {
      cwd: join(repo, "render-native"),
      env: { ...process.env, CARGO_TARGET_DIR: target },
      encoding: "utf8",
      timeout: 595_000,
    });
    if (built.status !== 0) {
      console.error(built.stderr || built.stdout);
      process.exit(1);
    }
  }
}

const scratch = mkdtempSync(join(tmpdir(), "wywo-card-fidelity-"));
const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail = "") => results.push([name, ok, detail]);

try {
  const browser = await launch(false);
  try {
    for (const fc of cases) {
      const caseDir = join(scratch, fc.name);
      const nativeDir = join(caseDir, "native");
      mkdirSync(nativeDir, { recursive: true });
      const recapPath = join(caseDir, "recap.json");
      const layoutPath = join(caseDir, "native-layout.json");
      writeFileSync(recapPath, JSON.stringify(fc.recap));
      const gen = spawnSync(renderBin, ["cards", recapPath, "--out-dir", nativeDir, "--layout", layoutPath], { encoding: "utf8", timeout: 120_000 });
      if (gen.status !== 0) throw new Error(`wywo-render cards (${fc.name}) failed: ${gen.stderr || gen.stdout}`);
      const nativeLayouts = JSON.parse(readFileSync(layoutPath, "utf8")) as Record<
        CardShape,
        { text: string; x0: number; x1: number; baseline: number; size: number; align: "left" | "center" | "right" }[]
      >;

      const page = await openStory(browser, "paused=1&nosound=1&t=999999", fc.recap, { width: 1440, height: 900 });
      try {
        for (const shape of CARD_SHAPES) {
          const spec = CARD_SPECS[shape];
          const data = await page.evaluate(async (sh) => {
            const s = (window as any).story;
            const encode = async (blob: Blob) => {
              const bytes = new Uint8Array(await blob.arrayBuffer());
              let bin = "";
              for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
              return btoa(bin);
            };
            // Record layout synchronously before awaiting PNG encoding so no frame redraw can overwrite audit.draws.
            s.audit.on = true;
            s.auditCard(sh);
            const draws = s.audit.draws.map((d: any) => ({
              s: d.s as string,
              x0: d.x0 as number,
              x1: d.x1 as number,
              y0: d.y0 as number,
              y1: d.y1 as number,
              ink: d.ink as [number, number],
              y: Math.round(d.y0 + (d.y1 - d.y0) * 0.78),
            }));
            s.audit.on = false;
            const b0: Blob = await s.card(sh);
            const hide = document.getElementById("hide") as HTMLInputElement;
            hide.checked = true;
            hide.dispatchEvent(new Event("change"));
            const b1: Blob = await s.card(sh);
            const altHidden = s.cardAlt(sh) as string;
            hide.checked = false;
            hide.dispatchEvent(new Event("change"));
            return { b0: await encode(b0), b1: await encode(b1), draws, alt: s.cardAlt(sh) as string, altHidden };
          }, shape);

          const buf0 = Buffer.from(data.b0, "base64");
          const buf1 = Buffer.from(data.b1, "base64");
          const [w, h] = pngSize(buf0);
          const pagePng = join(caseDir, `page-${shape}.png`);
          const nativePng = join(nativeDir, `card-${spec.width}x${spec.height}.png`);
          writeFileSync(pagePng, buf0);

          const prefix = `${fc.name}/${shape}`;
          check(`${prefix}: exact dimensions ${spec.width} × ${spec.height}`, w === spec.width && h === spec.height, `${w}x${h}`);

          const hay = `${data.draws.map((d) => d.s).join("\n")}\n${data.alt}\n${data.altHidden}`.toLowerCase();
          const leaks = fc.forbidden.filter((p) => hay.includes(p.toLowerCase()));
          check(
            `${prefix}: Hide personal text keeps the card identical and leak-free`,
            buf0.equals(buf1) && data.alt === data.altHidden && leaks.length === 0,
            leaks.length ? leaks.join(", ") : `${buf0.length} bytes`,
          );

          const expected = fc.expected[shape];
          const nativeTexts = nativeLayouts[shape] ?? [];
          const mismatches: string[] = [];
          if (data.draws.length !== expected.length) {
            mismatches.push(`page count ${data.draws.length} != ${expected.length}`);
          } else {
            for (let i = 0; i < expected.length; i++) {
              const got = data.draws[i];
              const want = expected[i];
              const gotX = want.align === "left" ? got.x0 : (got.x0 + got.x1) / 2;
              if (got.s !== want.text) mismatches.push(`[${i}] text ${JSON.stringify(got.s)} != ${JSON.stringify(want.text)}`);
              if (Math.abs(gotX - want.x) > 2) mismatches.push(`[${i}] ${JSON.stringify(got.s)} x ${gotX.toFixed(1)} != ${want.x}`);
              if (Math.abs(got.y - want.y) > 2) mismatches.push(`[${i}] ${JSON.stringify(got.s)} y ${got.y} != ${want.y}`);
            }
          }
          if (nativeTexts.length !== data.draws.length) {
            mismatches.push(`native count ${nativeTexts.length} != page count ${data.draws.length}`);
          } else {
            for (let i = 0; i < nativeTexts.length; i++) {
              const got = data.draws[i];
              const nat = nativeTexts[i];
              const gotX = nat.align === "left" ? got.x0 : (got.x0 + got.x1) / 2;
              const natX = nat.align === "left" ? nat.x0 : (nat.x0 + nat.x1) / 2;
              if (got.s !== nat.text) mismatches.push(`native[${i}] ${JSON.stringify(got.s)} != ${JSON.stringify(nat.text)}`);
              if (Math.abs(gotX - natX) > 2) mismatches.push(`native[${i}] ${JSON.stringify(nat.text)} x page=${gotX.toFixed(1)} native=${natX.toFixed(1)}`);
              if (Math.abs(got.y - nat.baseline) > 2) mismatches.push(`native[${i}] ${JSON.stringify(nat.text)} y page=${got.y} native=${nat.baseline.toFixed(1)}`);
            }
          }
          const outOfBounds = data.draws.filter((d) => d.x0 < 20 || d.x1 > spec.width - 20 || d.y0 < 20 || d.y1 > spec.height - 20);
          let overlaps = 0;
          for (let i = 0; i < data.draws.length; i++) {
            for (let j = i + 1; j < data.draws.length; j++) {
              const p = data.draws[i];
              const q = data.draws[j];
              if (Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0) > 2 && Math.min(p.ink[1], q.ink[1]) - Math.max(p.ink[0], q.ink[0]) > 2) overlaps++;
            }
          }
          check(
            `${prefix}: text matches card.rs x/y positions, stays in bounds and has no overlaps`,
            mismatches.length === 0 && outOfBounds.length === 0 && overlaps === 0,
            mismatches.length
              ? mismatches.slice(0, 3).join("; ")
              : outOfBounds.length
                ? `oob: ${outOfBounds.map((d) => `${d.s}(${Math.round(d.x0)}..${Math.round(d.x1)})`).join(", ")}`
                : `${data.draws.length} strings, overlaps ${overlaps}`,
          );

          const words = ssim(pagePng, nativePng, WORDS_CROP[shape]);
          const full = ssim(pagePng, nativePng);
          check(`${prefix}: typography panel SSIM >= ${WORDS_SSIM_MIN}`, words >= WORDS_SSIM_MIN, `${words.toFixed(4)}`);
          check(`${prefix}: full card SSIM >= ${FULL_SSIM_MIN}`, full >= FULL_SSIM_MIN, `${full.toFixed(4)}`);
        }
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

for (const [name, ok, detail] of results) console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
const failed = results.filter((r) => !r[1]).length;
console.log(`${results.length - failed}/${results.length} pass`);
process.exit(failed ? 1 : 0);
