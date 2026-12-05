import { AXIS, COL, FIG, FRAMES, NOTE, hoursOf, recordsGoneLine, sparseBoost, type Beat, type Buf, type Context, type Light, type Shape } from "../beats";
import * as F from "../format";
import { C_DIM, C_WARM, COOL_A, COOL_B, DUST, LOOK, ROLE, mix } from "../palette";
import * as T from "../type";
import { clamp, easeInOutSine, lerp, ramp, smooth } from "../util";
import type { PlannedBeat } from "./plan";

/**
 * 1. Your sky, the Ignition Cascade (locked 30 November): the title, then a warm fuse round the inner band as the prompt
 * count climbs, a cool launch outward as the agents' hours count up, and lights-out on the hours without you, the bloom.
 * A year with no time alone lands its bloom on the launch; a year with no agent records stays on the prompts.
 */
const TITLE_MS = 1400;
const FUSE_SWEEP_MS = 1500;
const FUSE_COUNT_MS = 1550;
const WORK_COUNT_MS = 1000;
const INNER = 286;
const MONTH_RADIUS = 476;
const HERO_WEIGHT = 280;
const FUSE_LIGHT = { exposure: 1.15, bloom: 0.95 };
const LAUNCH_LIGHT = { exposure: 1.28, bloom: 1.1 };
const QUIET_LIGHT = { exposure: 1.12, bloom: 0.92 };
const SETTLED_LIGHT = { exposure: 1.16, bloom: 0.98 };
const PEAK_LIGHT = { exposure: 1.82, bloom: 1.65 };
const WORDS_FADE = 220;
/** How long a beat's light takes to leave the last beat's, and with reduced motion how long its stars take to fade in. */
const EASE_IN = 400;
/** How long the title's spark takes to leap to the ring and light the fuse. */
const LEAP_MS = 200;
/** The dial: a dotted ring between the bands, a bead tick under each month's initial, and the coverage tick. */
const DIAL = { ring: 301, beads: 150, tick: [451, 455, 459], cover: [227, 233, 240, 246, 252] };
const DIAL_C = mix(COOL_A, COOL_B, 0.4);
/** A year with no agent work whose records did not expire: the clip's words for it (render-native/src/clip.rs). */
const UNMEASURED = "No agent work was measured.";

type Phase = "title" | "spark" | "eruption" | "alone";
type Words = (env: { ctx: CanvasRenderingContext2D; note?: string | null }, t: number, alpha: number, rm: boolean, last: boolean) => void;

export function sky({ d }: Context, shape: Shape): PlannedBeat[] {
  const wide = shape === "wide";
  const [width, height] = FRAMES[shape];
  const { cx, cy } = wide ? FIG : { cx: width / 2, cy: 820 };
  const scale = wide ? 0.94 : 1;
  const x = wide ? COL.x : cx;
  const align = wide ? "left" : "center";
  const textWidth = wide ? COL.w : 920;
  const prompts = d.recap.totals.prompts;
  const total = Math.max(0, d.recap.agentWork.minutes);
  const alone = clamp(d.recap.agentWork.minutesAlone, 0, total);
  const missing = d.coverage.none;
  const gone = missing && d.coverage.gone;
  const partial = d.coverage.partial && !missing;
  const hasCover = partial && !!d.coverage.label;
  const lost = recordsGoneLine(d.coverage.lost) ?? (partial ? "Older agent work is no longer on disk." : null);
  const year = F.parseDate(d.recap.period.to).y;
  /** A period that crosses New Year is named by its own range, never as "this year". */
  const since = F.parseDate(d.recap.period.from).y;
  const span = since < year ? `${since}–${year}` : String(year);
  const what = d.recap.totals.prompts === 1 ? "prompt you sent" : "prompts you sent";
  const sent = since < year ? `${what} from ${since} to ${year}.` : `${what} this year.`;
  const calendar = yearDial(d, year);
  const coverLeft = wide ? x : x - (measure(d.coverage.label, NOTE.size) + 22) / 2;
  const field = starfield(d, calendar, cx, cy, width, height, scale, hasCover, hasCover ? [coverLeft + 5, height - 71] : null);
  const plan: PlannedBeat[] = [];
  const phases: Phase[] = missing ? ["title", "spark"] : alone ? ["title", "spark", "eruption", "alone"] : ["title", "spark", "eruption"];

  function add(id: Phase, ms: number, own: NonNullable<Beat["light"]>, words: Words) {
    const start = plan.reduce((elapsed, beat) => elapsed + beat.ms, 0);
    const last = id === phases[phases.length - 1];
    const before = plan[plan.length - 1];
    /** Each beat's light eases in from where the beat before left it. */
    const light: NonNullable<Beat["light"]> = before
      ? (t, rm) => (t < EASE_IN ? fadeLight(before.beat.light!(before.ms, rm), own(t, rm), ramp(t, 0, EASE_IN, smooth)) : own(t, rm))
      : own;
    plan.push({
      id,
      scene: "sky",
      ms,
      beat: {
        textFadeMs: WORDS_FADE,
        fill(t, out, rm) {
          field(id, start + t, t, out, rm, ms);
        },
        light,
        text({ ctx, rm, note }, t, fade) {
          const alpha = (rm ? 1 : 0.4 + 0.6 * ramp(t, 0, 340, smooth)) * fade;
          const lit = id === "title" ? (rm ? 1 : ramp(t, 130, 900, smooth)) : 1;
          for (const { label, theta } of calendar.months) {
            const [mx, my] = point(cx, cy, theta, MONTH_RADIUS * scale);
            T.text(ctx, label, mx, my + 9, { size: AXIS.size, weight: 500, color: C_DIM, alpha: lit * AXIS.alpha * fade });
          }
          words({ ctx, note }, t, alpha, rm, last);
        },
      },
    });
  }

  function readout(ctx: CanvasRenderingContext2D, value: number, end: number, label: string, color: string, alpha: number) {
    const max = wide ? 218 : 180;
    const cap = wide ? textWidth : 396;
    const size = Math.floor(Math.min(max, (max * cap) / Math.max(1, T.numberWidth(ctx, F.int(end), max, HERO_WEIGHT))));
    ctx.font = T.font(HERO_WEIGHT, size);
    const baseline = wide ? 490 : cy + ctx.measureText("0").actualBoundingBoxAscent / 2;
    T.number(ctx, F.int(value), x, baseline, { size, weight: HERO_WEIGHT, align, alpha, color });
    const caption = T.fitWrap(ctx, label, 44, 34, 400, textWidth, 2);
    caption.lines.forEach((line, i) => T.text(ctx, line, x, (wide ? 582 : 1390) + i * 50, { size: caption.size, align, alpha }));
    return (wide ? 582 : 1390) + (caption.lines.length - 1) * 50;
  }

  /** Honesty lines under the readout: on the wide stage in the column, on the portrait stage under the ring. */
  function notes(ctx: CanvasRenderingContext2D, lines: string[], from: number, alpha: number): number {
    let y = from;
    for (const s of lines) {
      const w = T.fitWrap(ctx, s, NOTE.size, NOTE.size, 400, textWidth, wide ? 3 : 2);
      w.lines.forEach((l, k) => T.text(ctx, l, x, y + k * NOTE.size * 1.3, { size: NOTE.size, color: C_DIM, align, alpha: alpha * NOTE.alpha }));
      y += w.lines.length * NOTE.size * 1.3 + 10;
    }
    return y;
  }

  function coverage(ctx: CanvasRenderingContext2D, alpha: number) {
    if (!hasCover) return;
    T.text(ctx, d.coverage.label, coverLeft + 22, height - 61, { size: NOTE.size, color: C_DIM, align: "left", alpha: alpha * NOTE.alpha });
  }

  /** The smarter mode's note on the sky: warm, under the scene's lines, on the scene's last beat. */
  function agentNote(ctx: CanvasRenderingContext2D, note: string | null | undefined, y: number, alpha: number) {
    if (!note || alpha <= 0) return;
    const f = T.fitWrap(ctx, note, wide ? 30 : 28, 24, 400, textWidth, wide ? 2 : 1);
    f.lines.forEach((l, k) => T.text(ctx, l, x, y + k * f.size * 1.28, { size: f.size, color: C_WARM, align, alpha: alpha * 0.82 }));
  }

  add(
    "title",
    TITLE_MS,
    (t, rm) => fadeLight({ exposure: 1.2, bloom: 1.0 }, { exposure: 1.05, bloom: 0.85 }, rm ? 1 : ramp(t, 0, TITLE_MS, smooth)),
    ({ ctx }, _t, alpha) => {
      const title = T.fitLine(ctx, LOOK.brand.name, wide ? 94 : 88, 58, 300, textWidth);
      T.text(ctx, title.s, x, wide ? 441 : 237, { size: title.size, weight: 300, align, alpha });
      T.text(ctx, span, x, wide ? 520 : 306, { size: 36, color: C_DIM, align, alpha: alpha * 0.72 });
    },
  );

  add(
    "spark",
    missing ? 3600 : 2800,
    (t, rm) => (missing && !rm ? fadeLight(FUSE_LIGHT, PEAK_LIGHT, lightHit(t - (FUSE_COUNT_MS - WORK_COUNT_MS))) : FUSE_LIGHT),
    ({ ctx, note }, t, alpha, rm, last) => {
      const progress = rm ? 1 : fuseProgress(t, FUSE_COUNT_MS);
      readout(ctx, calendar.promptsAt(progress), prompts, sent, ROLE.number("prompts"), alpha);
      if (!missing) return;
      const late = alpha * (rm ? 1 : ramp(t, FUSE_COUNT_MS, 360, smooth));
      T.text(ctx, gone ? "Their records are gone." : UNMEASURED, x, wide ? 680 : 1500, { size: 34, align, alpha: late * 0.9 });
      const honest = gone ? [...(lost && lost !== "Their records are gone." ? [lost] : []), "Your prompts still cover the whole period."] : lost ? [lost] : [];
      const end = notes(ctx, honest, wide ? 744 : 1566, late);
      if (last) agentNote(ctx, note, wide ? end + 24 : 1790, late);
    },
  );

  if (missing) return plan;

  const work = total < 60 ? total : total / 60;
  const unit = hoursOf(total).unit;
  const label = alone ? `${unit} your agents worked.` : `${unit} your agents worked, always with you there.`;
  const foot = (ctx: CanvasRenderingContext2D, note: string | null | undefined, after: number, alpha: number, last: boolean, below = after) => {
    const at = below > after ? (wide ? below + 62 : Math.max(1530, below + 62)) : wide ? after + 72 : 1530;
    const end = notes(ctx, lost ? [lost] : [], at, alpha);
    if (last) agentNote(ctx, note, wide ? Math.max(end + 14, at) : 1700, alpha);
    coverage(ctx, alpha);
  };
  /** The opening's last beat keeps the numbers it does not headline as small lines under its caption, as the clip's first beat does. */
  const youSent = `You sent ${F.int(prompts)} ${prompts === 1 ? "prompt" : "prompts"}.`;
  const supporting = (ctx: CanvasRenderingContext2D, lines: string[], after: number, alpha: number) => {
    let y = after;
    for (const [k, s] of lines.entries()) {
      y += k ? (wide ? 44 : 46) : wide ? 54 : 56;
      const f = T.fitLine(ctx, s, 32, 26, 400, textWidth);
      T.text(ctx, f.s, x, y, { size: f.size, align, alpha: alpha * 0.8 });
    }
    return y;
  };
  add(
    "eruption",
    alone ? 2500 : 3400,
    (t, rm) => {
      const base = fadeLight(LAUNCH_LIGHT, QUIET_LIGHT, rm ? 1 : ramp(t, 0, 1350, smooth));
      return alone || rm ? base : fadeLight(base, PEAK_LIGHT, lightHit(t));
    },
    ({ ctx, note }, t, alpha, rm, last) => {
      const after = readout(ctx, work * (rm ? 1 : ramp(t, 0, WORK_COUNT_MS)), work, label, ROLE.number("agentMinutes"), alpha);
      foot(ctx, note, after, alpha, last, last ? supporting(ctx, [youSent], after, alpha) : after);
    },
  );

  if (alone) {
    const end = alone < 60 ? alone : alone / 60;
    const aloneUnit = alone < 60 ? "minutes" : "hours";
    add(
      "alone",
      3200,
      (t, rm) => {
        const base = fadeLight(QUIET_LIGHT, SETTLED_LIGHT, rm ? 1 : ramp(t, 0, WORK_COUNT_MS, smooth));
        return rm ? base : fadeLight(base, PEAK_LIGHT, lightHit(t));
      },
      ({ ctx, note }, t, alpha, rm, last) => {
        const after = readout(ctx, end * (rm ? 1 : ramp(t, 0, WORK_COUNT_MS)), end, `of those ${aloneUnit}, without you.`, ROLE.number("aloneMinutes"), alpha);
        const worked = hoursOf(total);
        foot(ctx, note, after, alpha, last, supporting(ctx, [youSent, `They worked ${worked.v} ${worked.unit} in all.`], after, alpha));
      },
    );
  }

  return plan;
}

function dialAlpha(phase: Phase, t: number, rm: boolean) {
  if (phase === "title") return 0.43 * (rm ? 1 : ramp(t, 130, 900, smooth));
  if (phase === "alone") return lerp(0.5, 0.28, ramp(t, 0, rm ? EASE_IN : 600, smooth));
  return 0.5;
}

function starfield(d: Context["d"], calendar: ReturnType<typeof yearDial>, cx: number, cy: number, width: number, height: number, scale: number, partial: boolean, dot: [number, number] | null): (phase: Phase, clock: number, t: number, out: Buf, rm: boolean, ms: number) => void {
  const nData = d.nWarm + d.nCool;
  const spark = d.n - 1;
  const boost = sparseBoost(nData);
  const maxPrompts = d.days.reduce((max, day) => Math.max(max, day.prompts), 1);
  const maxMinutes = d.days.reduce((max, day) => Math.max(max, day.minutes), 1);
  const orbit = Array.from({ length: nData }, (_, i) => {
    const day = d.days[d.day[i]];
    const fraction = calendar.offset(day.num + d.r0[i]);
    const theta = angle(fraction);
    const inner = INNER + (d.r1[i] - 0.5) * (8 + 42 * Math.sqrt(day.prompts / maxPrompts));
    const outer = 315 + (18 + 112 * Math.sqrt(day.minutes / maxMinutes)) * d.r1[i] ** 0.72;
    return { fraction, cos: Math.cos(theta), sin: Math.sin(theta), inner, outer };
  });

  /** The dial's beads, taken from the front of the sky's dust: where each sits, how large and how bright against the dial's alpha. */
  const beads: { x: number; y: number; s: number; a: number; cover?: "tick" | "dot" }[] = [];
  const room = Math.max(0, spark - nData - 40);
  const coverTheta = angle(calendar.offset(F.dayNumber(d.coverage.from)));
  if (dot) beads.push({ x: dot[0], y: dot[1], s: 7, a: 1.8, cover: "dot" });
  if (partial) for (const r of DIAL.cover) beads.push({ ...at(cx, cy, coverTheta, r * scale), s: 3.4, a: 1.6, cover: "tick" });
  for (const { theta } of calendar.months) for (const r of DIAL.tick) beads.push({ ...at(cx, cy, theta, r * scale), s: 2.2, a: 1.1 });
  const ringN = Math.max(0, Math.min(DIAL.beads, room - beads.length));
  for (let k = 0; k < ringN; k++) beads.push({ ...at(cx, cy, (k / ringN) * Math.PI * 2, DIAL.ring * scale), s: 1.9, a: 0.62 });
  beads.length = Math.min(beads.length, room);
  const first = nData;
  const dust = nData + beads.length;

  return (phase, clock, t, out, rm, ms) => {
    const dial = dialAlpha(phase, t, rm);
    /** The coverage beads come and go with the words beside them. */
    const words = ramp(t, 0, rm ? EASE_IN : 340, smooth) * (1 - ramp(t, ms - WORDS_FADE, WORDS_FADE, easeInOutSine));
    beads.forEach((b, k) => {
      const i = first + k;
      out.x[i] = b.x;
      out.y[i] = b.y;
      out.s[i] = b.s / boost.size;
      const shown = b.cover === "tick" ? (phase === "eruption" ? 0.8 * words : 0) : b.cover === "dot" ? (phase === "eruption" || phase === "alone" ? 0.8 * words : 0) : dial;
      out.a[i] = (shown * b.a * 0.5) / boost.alpha;
      [out.r[i], out.g[i], out.b[i]] = DIAL_C;
    });
    for (let i = dust; i < spark; i++) {
      out.x[i] = width * d.r0[i] + (rm ? 0 : 14 * Math.sin(0.00019 * clock + d.r1[i] * 6));
      out.y[i] = height * d.r2[i] + (rm ? 0 : 9 * Math.cos(0.00024 * clock + d.r0[i] * 6));
      out.s[i] = 1.8 + 3.9 * d.r3[i];
      out.a[i] = 0.13 + 0.41 * d.r1[i];
      [out.r[i], out.g[i], out.b[i]] = DUST;
    }

    const sweep = rm ? 1 : fuseProgress(t, FUSE_SWEEP_MS);
    /** With reduced motion nothing moves: what a beat brings fades in where it stands. */
    const fadeIn = rm ? ramp(t, 0, EASE_IN, smooth) : 1;
    const dim = phase === "alone" ? (rm ? fadeIn : ramp(t, 0, 600, smooth)) : 0;
    const flare = phase === "alone" ? (rm ? fadeIn : ramp(t, 120, 880, smooth)) : 0;
    const shift = rm ? 0 : 1;
    const hit = phase === "alone" && !rm ? lightHit(t) : 0;
    for (let i = 0; i < nData; i++) {
      const warm = i < d.nWarm;
      const solitary = !warm && !!d.alone[i];
      const { fraction, cos, sin, inner, outer } = orbit[i];
      let radius = inner;
      let alpha = 0;
      let size = warm ? 4.3 + 4.3 * d.r3[i] : 3.5 + 5 * d.r3[i];
      if (warm) {
        if (phase === "spark") {
          const arrival = (sweep - fraction) * FUSE_SWEEP_MS + Math.max(0, t - FUSE_SWEEP_MS);
          alpha = rm ? 0.72 * fadeIn : ramp(arrival, 0, 58, smooth) * (0.72 + 0.38 * Math.exp(-Math.max(0, arrival - 58) / 105));
        } else if (phase === "eruption" || phase === "alone") {
          radius *= 1 - 0.04 * dim * shift;
          alpha = lerp(0.72, 0.16, dim);
        }
      } else if (phase === "eruption") {
        const age = t - 750 * (0.78 * fraction + 0.22 * d.r2[i]);
        radius = lerp(inner, outer, rm ? 1 : ramp(age, 0, 640));
        alpha = 0.86 * (rm ? fadeIn : ramp(age, 0, 160, smooth));
      } else if (phase === "alone") {
        radius = outer + (shift * (solitary ? 16 * flare : -16 * dim)) / scale;
        alpha = solitary ? lerp(0.86, 1.08, flare) + 0.42 * hit : lerp(0.86, 0.12, dim);
        if (solitary) size *= lerp(1, LOOK.points.alone.sizeGain, flare);
      }

      out.x[i] = cx + cos * radius * scale;
      out.y[i] = cy + sin * radius * scale;
      out.s[i] = size;
      out.a[i] = alpha;
      out.r[i] = warm ? 1 : solitary ? lerp(0.63, 0.86, flare) : 0.31;
      out.g[i] = warm ? 0.56 + 0.19 * d.r2[i] : solitary ? lerp(0.82, 0.93, flare) : 0.64;
      out.b[i] = warm ? 0.25 + 0.11 * d.r2[i] : 1;
    }

    const fuse = phase === "spark" && !rm;
    const theta = angle(sweep);
    /** The title's spark: it leaps to the ring and runs as the fuse; with reduced motion it fades where it stands. */
    const titleEnd = 0.47;
    if (phase === "title") {
      out.x[spark] = cx;
      out.y[spark] = cy;
      out.s[spark] = lerp(20, 13, rm ? 1 : ramp(t, 0, TITLE_MS, smooth));
      out.a[spark] = lerp(0.9, titleEnd, rm ? 1 : ramp(t, 0, TITLE_MS, smooth));
    } else if (fuse) {
      const leap = ramp(t, 0, LEAP_MS, smooth);
      out.x[spark] = lerp(cx, cx + Math.cos(theta) * INNER * scale, leap);
      out.y[spark] = lerp(cy, cy + Math.sin(theta) * INNER * scale, leap);
      out.s[spark] = lerp(13, 9, leap);
      out.a[spark] = lerp(titleEnd, 1.08, leap) * (1 - ramp(t, FUSE_SWEEP_MS, 145, smooth));
    } else {
      out.x[spark] = cx;
      out.y[spark] = cy;
      out.s[spark] = 13;
      out.a[spark] = phase === "spark" ? titleEnd * (1 - ramp(t, 0, EASE_IN, smooth)) : 0;
    }
    [out.r[spark], out.g[spark], out.b[spark]] = ROLE.you;
  };
}

function yearDial(d: Context["d"], year: number) {
  const { from, to } = d.recap.period;
  const fullYear = F.parseDate(from).y === year;
  const start = F.dayNumber(fullYear ? `${year}-01-01` : from);
  const length = Math.max(1, (fullYear ? F.dayNumber(`${year + 1}-01-01`) : F.dayNumber(to) + 1) - start);
  const offset = (day: number) => clamp((day - start) / length, 0, 1);
  const sum = new Float64Array(length + 1);
  for (const day of d.days) sum[clamp(day.num - start + 1, 1, length)] += day.prompts;
  for (let i = 1; i <= length; i++) sum[i] += sum[i - 1];

  const first = F.parseDate(F.dateFromDayNumber(start));
  const step = Math.max(1, Math.ceil(length / 366));
  const months: { label: string; theta: number }[] = [];
  for (let month = first.m - 1; ; month += step) {
    const day = Date.UTC(first.y, month, 15) / 86_400_000;
    if (day >= start + length) break;
    if (day >= start) months.push({ label: F.monthInitial(month % 12), theta: angle(offset(day)) });
  }

  return {
    offset,
    months,
    promptsAt(progress: number) {
      const elapsed = progress * length;
      const i = Math.min(length - 1, Math.floor(elapsed));
      const raw = lerp(sum[i], sum[i + 1], elapsed - i);
      return sum[length] ? (d.recap.totals.prompts * raw) / sum[length] : d.recap.totals.prompts * progress;
    },
  };
}

function fuseProgress(t: number, duration: number) {
  const p = clamp(t / duration, 0, 1);
  return p * (0.66 + 0.34 * p);
}

function lightHit(t: number) {
  return t < WORK_COUNT_MS ? ramp(t, WORK_COUNT_MS - 570, 570, smooth) : Math.exp(-(((t - WORK_COUNT_MS) / 480) ** 2));
}

function fadeLight(from: Light, to: Light, p: number): Light {
  return { exposure: lerp(from.exposure, to.exposure, p), bloom: lerp(from.bloom, to.bloom, p) };
}

let meter: CanvasRenderingContext2D | null | undefined;
/** A line's width before any frame is drawn, for the stars set beside it; an estimate where there is no canvas. */
function measure(str: string, size: number, weight = 400): number {
  if (meter === undefined) meter = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  return meter ? T.measure(meter, str, size, weight) : str.length * size * 0.5;
}

const angle = (fraction: number) => -Math.PI / 2 + fraction * 2 * Math.PI;
const point = (cx: number, cy: number, theta: number, r: number): [number, number] => [cx + Math.cos(theta) * r, cy + Math.sin(theta) * r];
const at = (cx: number, cy: number, theta: number, r: number) => ({ x: cx + Math.cos(theta) * r, y: cy + Math.sin(theta) * r });
