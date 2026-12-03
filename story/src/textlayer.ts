/**
 * The type layer: drawn on a CPU canvas, which renders identically on every load, then uploaded to the GPU. Drawing it
 * costs a tenth of a millisecond, but uploading it about 2 ms per megapixel of backing store, most of a frame at a 4K
 * screen's density. So a frame's drawing is recorded first, call by call, through a stand-in for the context: state
 * (font, colours, transforms) reaches the real context at once, so text is measured as it is drawn, while paths, fills
 * and text wait. Each drawing call is filed under the bands of rows it can touch, in device pixels. When the drawing is
 * the same as the last frame's, nothing is drawn or uploaded; otherwise the whole layer is drawn again from the record,
 * exactly as it would have been drawn directly, and only the bands whose drawing changed are uploaded.
 */

/** Rows per band, in device pixels. */
const BAND = 32;
/** Calls that set state: they reach the real context at once, so measureText sees the font, and are replayed in order. */
const STATE = new Set(["save", "restore", "translate", "rotate", "scale", "setTransform", "resetTransform"]);
/** Calls that build a path: recorded, and drawn when the path is filled or stroked. */
const PATH = new Set(["beginPath", "moveTo", "lineTo", "arc", "ellipse", "closePath"]);
/** Calls that mark the canvas. */
const DRAW = new Set(["fill", "stroke", "fillText", "strokeText", "fillRect", "clearRect"]);
/** Calls that only read. */
const READ = new Set(["measureText", "getTransform"]);

type Op = { name: string; args: unknown[]; set: boolean };

export class TextLayer {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  private bands: string[] = [];
  private frame: [number, number];
  /** Bands uploaded by the last draw(), for checks: -1 when the layer was drawn whole. */
  lastUploaded = -1;
  /** Every mark the last draw() made other than filled text (strokes, filled paths, rectangles), by call name, for checks. */
  lastMarks: string[] = [];

  constructor(frame: [number, number]) {
    this.frame = frame;
    this.canvas = document.createElement("canvas");
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true })!;
  }

  /** Sizes the layer to the backing store; positions stay in the frame's units. The next draw uploads every band. */
  resize(w: number, h: number) {
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx.setTransform(w / this.frame[0], 0, 0, h / this.frame[1], 0, 0);
    this.bands = [];
  }

  /**
   * Draws a frame's type with `paint` and returns the rows, in device pixels, that changed since the last frame, as
   * [first, end) ranges: empty when nothing changed, and every row the first time.
   */
  draw(paint: (ctx: CanvasRenderingContext2D) => void): [number, number][] {
    const real = this.ctx;
    const h = this.canvas.height;
    const n = Math.ceil(h / BAND);
    const ops: Op[] = [];
    const marks: string[] = [];
    const bands: string[] = new Array(n).fill("");
    let path: string[] = [];
    let pathY = [Infinity, -Infinity];
    const spanY = (x: number, y: number, pad: number) => {
      const m = real.getTransform();
      const dy = m.b * x + m.d * y + m.f;
      const k = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d)) * pad;
      return [dy - k, dy + k];
    };
    const scale = () => {
      const m = real.getTransform();
      return Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
    };
    const matrix = () => {
      const m = real.getTransform();
      return `${m.a},${m.b},${m.c},${m.d},${m.e},${m.f}`;
    };
    const file = (key: string, y0: number, y1: number) => {
      const a = Math.max(0, Math.floor((y0 - 2) / BAND));
      const b = Math.min(n - 1, Math.floor((y1 + 2) / BAND));
      for (let i = a; i <= b; i++) bands[i] += key;
    };
    const state = () => {
      const c = real as CanvasRenderingContext2D & { letterSpacing?: string; textRendering?: string };
      return `${real.font}|${real.textAlign}|${real.textBaseline}|${String(real.fillStyle)}|${String(real.strokeStyle)}|${real.lineWidth}|${real.lineCap}|${real.lineJoin}|${c.letterSpacing}|${c.textRendering}|${matrix()}`;
    };
    const fontPx = () => Number(/(\d+(?:\.\d+)?)px/.exec(real.font)?.[1] ?? 40);
    const rec = new Proxy(real, {
      get(target, prop) {
        const v = Reflect.get(target, prop, target);
        if (typeof v !== "function") return v;
        const name = String(prop);
        if (READ.has(name)) return v.bind(target);
        if (STATE.has(name))
          return (...args: unknown[]) => {
            ops.push({ name, args, set: false });
            return v.apply(target, args);
          };
        if (PATH.has(name))
          return (...args: unknown[]) => {
            ops.push({ name, args, set: false });
            if (name === "beginPath") {
              path = [];
              pathY = [Infinity, -Infinity];
            }
            path.push(`${name}(${args.join(",")})@${matrix()}`);
            if (args.length >= 2) {
              const r = name === "arc" ? Number(args[2]) : name === "ellipse" ? Math.max(Number(args[2]), Number(args[3])) : 0;
              const [y0, y1] = spanY(Number(args[0]), Number(args[1]), r);
              pathY = [Math.min(pathY[0], y0), Math.max(pathY[1], y1)];
            }
          };
        if (DRAW.has(name))
          return (...args: unknown[]) => {
            ops.push({ name, args, set: false });
            if (name !== "fillText") marks.push(name);
            const s = state();
            if (name === "fill" || name === "stroke") {
              const pad = (name === "stroke" ? real.lineWidth * scale() : 0) + 4;
              file(`${name}:${s}:${path.join(";")}\n`, pathY[0] - pad, pathY[1] + pad);
            } else if (name === "fillText" || name === "strokeText") {
              const [y0, y1] = spanY(Number(args[1]), Number(args[2]), fontPx() * 1.3 + real.lineWidth);
              file(`${name}:${s}:${args.join(",")}\n`, y0, y1);
            } else {
              const [x, y, w, hh] = args.map(Number);
              const ys = [spanY(x, y, 1), spanY(x + w, y + hh, 1), spanY(x + w, y, 1), spanY(x, y + hh, 1)].flat();
              file(`${name}:${s}:${args.join(",")}\n`, Math.min(...ys), Math.max(...ys));
            }
          };
        throw new Error(`The type layer does not record ${name}()`);
      },
      set(target, prop, value) {
        ops.push({ name: String(prop), args: [value], set: true });
        return Reflect.set(target, prop, value, target);
      },
    });
    real.save();
    paint(rec);
    real.restore();
    this.lastMarks = marks;

    const whole = this.bands.length !== n;
    const changed: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      if (!whole && bands[i] === this.bands[i]) continue;
      const y0 = i * BAND;
      const y1 = Math.min(h, y0 + BAND);
      const last = changed[changed.length - 1];
      if (last && last[1] === y0) last[1] = y1;
      else changed.push([y0, y1]);
    }
    this.bands = bands;
    this.lastUploaded = whole ? -1 : changed.reduce((a, [y0, y1]) => a + Math.ceil((y1 - y0) / BAND), 0);
    if (!changed.length) return changed;

    const [W, H] = this.frame;
    real.clearRect(0, 0, W, H);
    real.save();
    const any = real as unknown as Record<string, unknown>;
    for (const op of ops) {
      if (op.set) any[op.name] = op.args[0];
      else (any[op.name] as (...a: unknown[]) => unknown).apply(real, op.args);
    }
    real.restore();
    return changed;
  }
}
