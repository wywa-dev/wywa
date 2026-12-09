import type { Recap } from "../../schema/recap";
import { archetypeOf } from "./archetypes";
import { cardNumbers, type Context } from "./beats";
import { placeFigure } from "./fleet";
import * as F from "./format";
import { FLOATS_PER_POINT, Renderer } from "./gl";
import { BG, C_DIM, C_INK, C_WARM, COOL_A, COOL_B, css, hex, LOOK, mix, ROLE, type RGB } from "./palette";
import { yearRing } from "./ring";
import * as T from "./type";
import { rng } from "./util";

export type CardShape = "wide" | "feed" | "story";

export const CARD_SHAPES: readonly CardShape[] = ["wide", "feed", "story"];

export interface CardSpec {
  width: number;
  height: number;
  name: string;
  ratio: string;
  label: string;
  suffix: string;
  center: [number, number];
  radius: number;
}

/** Geometry for each share card shape, matching render-native/src/card.rs (`Shape`). */
export const CARD_SPECS: Record<CardShape, CardSpec> = {
  wide: { width: 1200, height: 675, name: "Wide", ratio: "16:9", label: "Wide 16:9", suffix: "", center: [310, 337], radius: 185 },
  feed: { width: 1080, height: 1350, name: "Feed", ratio: "4:5", label: "Feed 4:5", suffix: "-feed", center: [540, 350], radius: 185 },
  story: { width: 1080, height: 1920, name: "Story", ratio: "9:16", label: "Story 9:16", suffix: "-story", center: [540, 560], radius: 270 },
};

const DEFAULT_LIGHT = { exposure: LOOK.bloom.exposure, bloom: LOOK.bloom.strength };

const whole = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0);

/**
 * The archetype's name and tagline; for an unknown id, "Your constellation" with a fallback description derived solely
 * from allowed numeric measurements (matching render-native/src/card.rs `name_and_tag`), never free-text evidence.
 * Active days are omitted when they exceed the recap's valid period span so inconsistent inputs never print a contradiction.
 */
export function nameAndTag(recap: Recap, shown: string[]): { name: string; tag: string } {
  const arch = archetypeOf(recap.archetype?.id);
  if (arch.tagline) return { name: arch.name, tag: arch.tagline };
  const periodDays =
    F.validDate(recap.period?.from) && F.validDate(recap.period?.to)
      ? F.dayNumber(recap.period.to) - F.dayNumber(recap.period.from) + 1
      : null;
  const parts: string[] = [];
  const activeDays = whole(recap.totals?.activeDays);
  const sessions = whole(recap.totals?.sessions);
  const prompts = whole(recap.totals?.prompts);
  if (activeDays > 0 && (periodDays === null || (periodDays > 0 && activeDays <= periodDays))) {
    parts.push(`${F.int(activeDays)} active ${F.plural(activeDays, "day", "days")}`);
  }
  if (sessions > 0) parts.push(`${F.int(sessions)} ${F.plural(sessions, "session", "sessions")}`);
  else if (prompts > 0) {
    const p = F.int(prompts);
    if (!shown.includes(p)) parts.push(`${p} ${F.plural(prompts, "prompt", "prompts")}`);
  }
  return { name: arch.name, tag: parts.join(" · ") };
}

/** "while you were away · 2026" (or "… · 8 Oct 2026" for a single-day period, plus " · N machines" when merged), matching card.rs `brand_and_period`. */
export function cardBrandAndPeriod(recap: Recap): string {
  const to = String(recap.period?.to ?? "");
  const year = to.slice(0, 4);
  let base = LOOK.brand.name;
  if (/^\d{4}$/.test(year) && year !== "0000" && !(to.length > 4 && to[4] !== "-")) {
    const from = String(recap.period?.from ?? "");
    const day = from === to && F.validDate(to) ? F.shortDate(to) : "";
    base = day ? `${LOOK.brand.name} · ${day} ${year}` : `${LOOK.brand.name} · ${year}`;
  }
  const machines = recap.engine?.machines;
  return typeof machines === "number" && Number.isInteger(machines) && machines > 1 ? `${base} · ${machines} machines` : base;
}

/** Safe screen-reader description of a rendered share card; carries no personal text. */
export function cardAltText(c: Context, shape: CardShape): string {
  const recap = c.d.recap;
  const stats = cardNumbers(c);
  const { name } = nameAndTag(recap, stats.map((x) => x.v));
  const nums = stats.map((x) => `${x.v} ${x.label}`).join("; ");
  return `${CARD_SPECS[shape].label} Night card — ${name}: ${nums}. ${cardBrandAndPeriod(recap)}. ${LOOK.brand.command}`;
}

function fitTracked(ctx: CanvasRenderingContext2D, str: string, size: number, maxWidth: number, weight: number, tracking = 0): number {
  const w = T.measure(ctx, str, size, weight, tracking);
  return w > maxWidth ? (size * maxWidth) / Math.max(w, 1e-3) : size;
}

function fitNumber(ctx: CanvasRenderingContext2D, str: string, size: number, maxWidth: number, weight: number): number {
  const w = T.numberWidth(ctx, str, size, weight);
  return w > maxWidth ? (size * maxWidth) / Math.max(w, 1e-3) : size;
}

/**
 * Draws the card's typography, divider rules and `npx wywa` chip onto `tctx`, mirroring `render-native/src/card.rs`
 * for Wide (1200 × 675), Feed (1080 × 1350) and Story (1080 × 1920). Always uses safe fields only (personal text hidden).
 */
export function drawCardType(tctx: CanvasRenderingContext2D, c: Context, shape: CardShape): void {
  const recap = c.d.recap;
  const d = c.d;
  const stats = cardNumbers(c);
  const { name, tag } = nameAndTag(recap, stats.map((x) => x.v));
  const brand = cardBrandAndPeriod(recap);
  const cover = d.coverage.partial && whole(recap.agentWork?.minutes) > 0 && F.validDate(recap.coverage?.agentWorkFrom) ? `agent work since ${F.shortDate(recap.coverage.agentWorkFrom)}` : "";
  const tracking = LOOK.type.tracking.brand;
  const ruleStyle = `rgba(${C_INK}, 0.14)`;

  if (shape === "wide") {
    const X = 600;
    const WIDTH = 1150 - X;
    const ns = fitTracked(tctx, name, 76, WIDTH, LOOK.type.weight.hero);
    T.text(tctx, name, X, 120, { size: ns, weight: LOOK.type.weight.hero, color: ROLE.name, align: "left" });
    if (tag) {
      T.wrapBalanced(tctx, tag, 24, LOOK.type.weight.body, WIDTH)
        .slice(0, 2)
        .forEach((l, j) => T.text(tctx, l, X, 160 + j * 30, { size: 24, weight: LOOK.type.weight.body, color: C_DIM, align: "left" }));
    }
    stats.forEach((x, i) => {
      const cx = X + i * 285;
      const s = fitNumber(tctx, x.v, 116, 260, LOOK.type.weight.number);
      T.number(tctx, x.v, cx, 330, { size: s, weight: LOOK.type.weight.number, align: "left", color: ROLE.number(x.key) });
      T.wrap(tctx, x.label, 21, LOOK.type.weight.label, stats.length === 1 ? WIDTH : 260)
        .slice(0, 2)
        .forEach((l, j) => T.text(tctx, l, cx, 366 + j * 28, { size: 21, weight: LOOK.type.weight.label, color: C_DIM, align: "left" }));
    });
    if (cover) T.text(tctx, cover, X, 404, { size: 21, weight: LOOK.type.weight.label, color: C_DIM, align: "left" });
    tctx.fillStyle = ruleStyle;
    tctx.fillRect(X, 438, WIDTH, 1);
    const bs = fitTracked(tctx, brand, 60, WIDTH, 300, tracking);
    T.text(tctx, brand, X, 516, { size: bs, weight: 300, align: "left", tracking });
    const cmd = { size: 46, weight: LOOK.type.weight.title, color: C_WARM, tracking };
    T.chip(tctx, LOOK.brand.command, X + T.measure(tctx, LOOK.brand.command, cmd.size, cmd.weight, tracking) / 2 + cmd.size * 0.62, 600, cmd);
    return;
  }

  const isStory = shape === "story";
  const nameY = isStory ? 1065 : 715;
  const numsY = isStory ? 1390 : 960;
  const ns = fitTracked(tctx, name, isStory ? 112 : 96, 940, LOOK.type.weight.hero);
  T.text(tctx, name, 540, nameY, { size: ns, weight: LOOK.type.weight.hero, color: ROLE.name, align: "center" });
  if (tag) {
    const ts = fitTracked(tctx, tag, isStory ? 36 : 32, 940, LOOK.type.weight.body);
    T.text(tctx, tag, 540, nameY + (isStory ? 64 : 54), { size: ts, weight: LOOK.type.weight.body, color: C_DIM, align: "center" });
  }
  tctx.fillStyle = ruleStyle;
  tctx.fillRect(90, numsY - (isStory ? 220 : 148), 900, 1);
  const maxNumW = stats.length === 1 ? 900 : 420;
  stats.forEach((x, i) => {
    const cx = stats.length === 1 ? 540 : i === 0 ? 300 : 780;
    const s = fitNumber(tctx, x.v, isStory ? 170 : 150, maxNumW, LOOK.type.weight.number);
    T.number(tctx, x.v, cx, numsY, { size: s, weight: LOOK.type.weight.number, align: "center", color: ROLE.number(x.key) });
    T.wrap(tctx, x.label, 30, LOOK.type.weight.label, 400)
      .slice(0, 2)
      .forEach((l, j) => T.text(tctx, l, cx, numsY + 56 + j * 40, { size: 30, weight: LOOK.type.weight.label, color: C_DIM, align: "center" }));
  });
  if (cover) T.text(tctx, cover, 540, isStory ? 1508 : 1062, { size: 30, weight: LOOK.type.weight.label, color: C_DIM, align: "center" });
  if (isStory) {
    tctx.fillStyle = ruleStyle;
    tctx.fillRect(90, 1570, 900, 1);
    const bs = fitTracked(tctx, brand, 92, 920, 300, tracking);
    T.text(tctx, brand, 540, 1690, { size: bs, weight: 300, align: "center", tracking });
    T.chip(tctx, LOOK.brand.command, 540, 1826, { size: 68, weight: LOOK.type.weight.title, color: C_WARM, tracking });
  } else {
    tctx.fillStyle = ruleStyle;
    tctx.fillRect(90, 1100, 900, 1);
    const bs = fitTracked(tctx, brand, 76, 900, 300, tracking);
    T.text(tctx, brand, 540, 1190, { size: bs, weight: 300, align: "center", tracking });
    T.chip(tctx, LOOK.brand.command, 540, 1294, { size: 56, weight: LOOK.type.weight.title, color: C_WARM, tracking });
  }
}

/**
 * Renders one of the three Night share cards as a PNG Blob, mirroring `render-native/src/card.rs`:
 * Wide (1200 × 675), Feed (1080 × 1350) or Story (1080 × 1920), always with personal text hidden.
 */
export async function renderCardPng(c: Context, shape: CardShape): Promise<Blob> {
  const spec = CARD_SPECS[shape];
  const { width: CW, height: CH, center: MC, radius: MR } = spec;
  const { d, fig } = c;
  const recap = d.recap;
  const rnd = rng(d.seed ^ 0xca4d);
  const P = placeFigure(fig, MC[0], MC[1], MR * 2, 0, d.seed ^ 0x51de);
  const edgePx = fig.edges.reduce((a, [p, q]) => a + Math.hypot(P.vx[q][0] - P.vx[p][0], P.vx[q][1] - P.vx[p][1]), 0);
  const EDGE = Math.round(edgePx * 1.6);
  const edges = placeFigure(fig, MC[0], MC[1], MR * 2, EDGE, d.seed ^ 0x51de);
  const ringRadius = MR * 1.18;
  const ring = yearRing(recap, ringRadius);
  const total = ring.length + EDGE + fig.verts.length * 2;
  const r = new Renderer(document.createElement("canvas"), CW, CH, total, BG);
  try {
    const data = new Float32Array(total * FLOATS_PER_POINT);
    let k = 0;
    const put = (x: number, y: number, s: number, col: RGB, a: number) => {
      const j = k++ * FLOATS_PER_POINT;
      data[j] = x;
      data[j + 1] = y;
      data[j + 2] = s;
      data[j + 3] = col[0] * a;
      data[j + 4] = col[1] * a;
      data[j + 5] = col[2] * a;
    };
    const kind = (p: typeof LOOK.points.warm, t: number): RGB => mix(hex(p.from), hex(p.to), t);
    const size = (p: typeof LOOK.points.warm, t: number) => p.size[0] + (p.size[1] - p.size[0]) * t;
    const sk = ringRadius / 300;
    const ek = MR / 320;
    for (const q of ring) {
      const p = q.warm ? LOOK.points.warm : LOOK.points.cool;
      put(MC[0] + q.r * Math.cos(q.a), MC[1] + q.r * Math.sin(q.a), size(p, rnd()) * Math.max(sk, 0.75), kind(p, rnd()), (q.warm ? 0.8 : 0.4) * (0.5 + 0.5 * rnd()));
    }
    const worked = (recap.agentWork?.minutes ?? 0) > 0;
    for (let j = 0; j < EDGE; j++) put(edges.px[j], edges.py[j], size(LOOK.points.cool, rnd()) * Math.max(ek, 0.7), kind(worked ? LOOK.points.cool : LOOK.points.warm, rnd()), 0.55);
    const coolStar = mix(COOL_A, COOL_B, 0.6);
    const star = worked ? coolStar : hex(LOOK.color.ink);
    const lineC = worked ? coolStar : kind(LOOK.points.warm, 0.6);
    fig.verts.forEach((_, v) => {
      const root = v === fig.root;
      const dia = LOOK.points.hero * (0.65 + 0.35 * (fig.weight[v] ?? 1)) * Math.max(ek, 0.75) * (root ? 1.25 : 1);
      const col = root ? ROLE.you : star;
      put(P.vx[v][0], P.vx[v][1], dia, col, root ? 2.6 : 2.0);
      put(P.vx[v][0], P.vx[v][1], dia * 3.2, col, 0.32);
    });
    const tc = document.createElement("canvas");
    tc.width = CW;
    tc.height = CH;
    const tctx = tc.getContext("2d")!;
    fig.edges.forEach(([a, b]) => T.hairline(tctx, [P.vx[a], P.vx[b]], 0.22, 2 * Math.max(ek, 0.7), css(lineC), 1));
    drawCardType(tctx, c, shape);
    r.uploadText(tc);
    r.draw(data, total, DEFAULT_LIGHT);
    return await new Promise<Blob>((res, rej) => r.canvas.toBlob((b) => (b ? res(b) : rej(new Error("The card could not be drawn."))), "image/png"));
  } finally {
    r.dispose();
  }
}
