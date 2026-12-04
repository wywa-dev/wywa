import look from "../../look/constellation.json";

const f = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const G = look.glow;
const B = look.bloom;
const V = B.vignette;

/**
 * A point is drawn no smaller than a device pixel, so one the density shrinks below that keeps its pixel and gives up
 * the light of the area it lost. At the frame's own size every point keeps its colour exactly.
 */
const POINT_VS = `#version 300 es
in vec2 aPos;
in float aSize;
in vec3 aCol;
uniform vec2 uRes;
uniform vec4 uFrame;
uniform float uScale;
out vec3 vCol;
void main() {
  vec2 uv = uFrame.xy + (aPos / uRes) * uFrame.zw;
  vec2 c = uv * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y, 0.0, 1.0);
  float size = aSize * uScale;
  gl_PointSize = size;
  float was = min(aSize * aSize, 1.0);
  vCol = was > 0.0 ? aCol * (min(size * size, 1.0) / was) : aCol;
}`;

const POINT_FS = /* glsl */ `#version 300 es
precision highp float;
in vec3 vCol;
out vec4 o;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(d, d);
  if (r2 > 1.0) discard;
  float core = exp(-r2 * ${f(G.core)});
  float halo = exp(-r2 * ${f(G.halo)}) * ${f(G.haloGain)} * (1.0 - r2);
  o = vec4(vCol * (core + halo), 1.0);
}`;

const QUAD_VS = `#version 300 es
const vec2 P[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = P[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const DOWN_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexel;
out vec4 o;
void main() {
  vec3 c = texture(uTex, vUv + uTexel * vec2(-1.0, -1.0)).rgb
         + texture(uTex, vUv + uTexel * vec2( 1.0, -1.0)).rgb
         + texture(uTex, vUv + uTexel * vec2(-1.0,  1.0)).rgb
         + texture(uTex, vUv + uTexel * vec2( 1.0,  1.0)).rgb;
  o = vec4(c * 0.25, 1.0);
}`;

/**
 * The bloom's first step down from a scene drawn at the screen's density, to the bloom's own size, a quarter of the frame's:
 * a grid of `uTaps` × `uTaps` bilinear taps, each the mean of 2 × 2 texels, that covers every texel under the bloom's pixel.
 */
const REDUCE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uStep;
uniform int uTaps;
out vec4 o;
void main() {
  vec3 c = vec3(0.0);
  float h = float(uTaps - 1) * 0.5;
  for (int j = 0; j < 8; j++) {
    if (j >= uTaps) break;
    for (int i = 0; i < 8; i++) {
      if (i >= uTaps) break;
      c += texture(uTex, vUv + uStep * vec2(float(i) - h, float(j) - h)).rgb;
    }
  }
  o = vec4(c / float(uTaps * uTaps), 1.0);
}`;

const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uDir;
out vec4 o;
void main() {
  vec3 c = texture(uTex, vUv).rgb * 0.2270270270;
  c += texture(uTex, vUv + uDir * 1.3846153846).rgb * 0.3162162162;
  c += texture(uTex, vUv - uDir * 1.3846153846).rgb * 0.3162162162;
  c += texture(uTex, vUv + uDir * 3.2307692308).rgb * 0.0702702703;
  c += texture(uTex, vUv - uDir * 3.2307692308).rgb * 0.0702702703;
  o = vec4(c, 1.0);
}`;

const COMPOSITE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uBloomA;
uniform sampler2D uBloomB;
uniform sampler2D uText;
uniform float uExposure;
uniform float uBloom;
uniform vec3 uBg;
uniform vec4 uFrame;
uniform vec2 uFrameOrigin;
out vec4 o;
float hash(vec2 p) {
  p = fract(p * vec2(443.897, 441.423));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}
void main() {
  vec3 s = texture(uScene, vUv).rgb;
  vec3 b = texture(uBloomA, vUv).rgb * ${f(B.levels[0].weight)} + texture(uBloomB, vUv).rgb * ${f(B.levels[1].weight)};
  vec3 c = s + b * uBloom;
  c = vec3(1.0) - exp(-c * uExposure);
  vec2 tuv = (vec2(vUv.x, 1.0 - vUv.y) - uFrame.xy) / uFrame.zw;
  vec2 q = (tuv - vec2(${f(V.center[0])}, ${f(V.center[1])})) * vec2(${f(V.scale[0])}, ${f(V.scale[1])});
  float v = 1.0 - smoothstep(${f(V.inner)}, ${f(V.outer)}, length(q));
  vec3 bg = uBg * (${f(V.floor)} + ${f(1 - V.floor)} * v);
  c = bg + c * (1.0 - bg);
  c += (hash(gl_FragCoord.xy - uFrameOrigin) - 0.5) * ${f(B.dither)};
  vec4 t = (tuv.x >= 0.0 && tuv.x <= 1.0 && tuv.y >= 0.0 && tuv.y <= 1.0) ? texture(uText, tuv) : vec4(0.0);
  c = c * (1.0 - t.a) + t.rgb;
  o = vec4(c, 1.0);
}`;

interface Target {
  fb: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

export interface FrameParams {
  exposure: number;
  bloom: number;
}

export const FLOATS_PER_POINT = 6;

/** Everything the renderer holds in a GL context; a lost context loses all of it. */
interface Resources {
  pointProg: WebGLProgram;
  downProg: WebGLProgram;
  reduceProg: WebGLProgram;
  blurProg: WebGLProgram;
  compProg: WebGLProgram;
  u: {
    pointRes: WebGLUniformLocation | null;
    pointFrame: WebGLUniformLocation | null;
    pointScale: WebGLUniformLocation | null;
    downTex: WebGLUniformLocation | null;
    downTexel: WebGLUniformLocation | null;
    reduceTex: WebGLUniformLocation | null;
    reduceTaps: WebGLUniformLocation | null;
    reduceStep: WebGLUniformLocation | null;
    blurTex: WebGLUniformLocation | null;
    blurDir: WebGLUniformLocation | null;
    compScene: WebGLUniformLocation | null;
    compBloomA: WebGLUniformLocation | null;
    compBloomB: WebGLUniformLocation | null;
    compText: WebGLUniformLocation | null;
    compExposure: WebGLUniformLocation | null;
    compBloom: WebGLUniformLocation | null;
    compBg: WebGLUniformLocation | null;
    compFrame: WebGLUniformLocation | null;
    compFrameOrigin: WebGLUniformLocation | null;
  };
  vao: WebGLVertexArrayObject;
  quadVao: WebGLVertexArrayObject;
  buf: WebGLBuffer;
  scene: Target;
  qa: Target;
  qb: Target;
  ea: Target;
  eb: Target;
  text: WebGLTexture;
}

const ATTRIBUTES: WebGLContextAttributes = {
  antialias: false,
  alpha: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: false,
  preserveDrawingBuffer: true,
  powerPreference: "high-performance",
};

/**
 * How long to wait before the first, second and third new canvas within CAP_WINDOW_MS of each other. The first comes at
 * once: Chrome makes its first attempt to restore a real loss a second after the loss event (kDurationBetweenRestoreAttempts
 * in webgl_rendering_context_base.cc) and never restores one WEBGL_lose_context made, so waiting for it only leaves the
 * page black. A second loss soon after gives the GPU process a quarter of a second, a third Chrome's own second between
 * restore attempts. A fourth loss within CAP_WINDOW_MS means WebGL is not usable here, and the renderer gives up.
 */
const RETRY_MS = [0, 250, 1000];
const CAP_WINDOW_MS = 30_000;

/** Dispatched, bubbling, on the renderer's canvas when it gives up; `detail` says why. */
export const WEBGL_FAILED = "wywo-webgl-failed";

/**
 * Draws points, bloom and a text layer into a WebGL2 canvas. Points are placed in the frame's own units (`width` ×
 * `height`); the canvas's backing store may be any size, as the screen shows it, and points and type are drawn at that
 * density. The bloom is always a quarter and an eighth of the frame's units, so it looks the same at every density.
 * A browser that loses the context (a GPU reset, a driver update, a laptop waking) may never give it back, so the
 * renderer never waits for it: it puts a fresh canvas in the lost one's place, with the same attributes, rebuilds every
 * resource in its context and draws its last frame again. `canvas` is always the one in use. dispose() lets the context
 * go for good.
 */
export class Renderer {
  private el: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private r: Resources | null = null;
  private capacity: number;
  private bg: [number, number, number];
  private frame: [number, number];
  private backing: [number, number];
  private textDims: [number, number];
  private disposed = false;
  private failed = false;
  private swaps: number[] = [];
  private timer = 0;
  private lastText: HTMLCanvasElement | null = null;
  private lastFrame: { data: Float32Array; count: number; p: FrameParams } | null = null;
  /** The GPU's largest backing store, as the last live context gave it: a resize while the context is lost uses it. */
  private limit = Infinity;

  constructor(canvas: HTMLCanvasElement, width: number, height: number, capacity: number, bg: [number, number, number], backing: [number, number] = [width, height]) {
    this.el = canvas;
    this.capacity = capacity;
    this.bg = bg;
    this.frame = [width, height];
    const gl = canvas.getContext("webgl2", ATTRIBUTES);
    if (!gl) throw new Error("WebGL2 is not available in this browser.");
    this.gl = gl;
    this.limit = limitOf(gl);
    this.backing = fitWithin(backing[0], backing[1], this.limit);
    this.textDims = this.computeTextDims();
    canvas.width = this.backing[0];
    canvas.height = this.backing[1];
    this.watch(canvas);
    if (!this.build()) this.recover();
  }

  get canvas(): HTMLCanvasElement {
    return this.el;
  }

  /** Backing pixels occupied by the centered logical frame inside the full-viewport canvas. */
  get textSize(): [number, number] {
    return [this.textDims[0], this.textDims[1]];
  }

  /** Visible canvas bounds in logical frame coordinates: `[minX, minY, maxX, maxY]`. */
  get viewportBounds(): [number, number, number, number] {
    const [fw, fh] = this.frame;
    const [bw, bh] = this.backing;
    const scale = Math.min(bw / fw, bh / fh);
    const mx = Math.max(0, (bw / scale - fw) * 0.5);
    const my = Math.max(0, (bh / scale - fh) * 0.5);
    return [-mx, -my, fw + mx, fh + my];
  }

  private frameRect(): [number, number, number, number, number] {
    const [fw, fh] = this.frame;
    const [bw, bh] = this.backing;
    const scale = Math.min(bw / fw, bh / fh);
    const rw = fw * scale;
    const rh = fh * scale;
    return [(bw - rw) * 0.5 / bw, (bh - rh) * 0.5 / bh, rw / bw, rh / bh, scale];
  }

  private computeTextDims(): [number, number] {
    const [fw, fh] = this.frame;
    const [bw, bh] = this.backing;
    if (Math.abs(bw / bh - fw / fh) < 1e-4) return [bw, bh];
    const scale = Math.min(bw / fw, bh / fh);
    return [Math.max(1, Math.round(fw * scale)), Math.max(1, Math.round(fh * scale))];
  }

  private bloomSizes(): [number, number, number, number] {
    const [fw, fh] = this.frame;
    const [bw, bh] = this.backing;
    if (Math.abs(bw / bh - fw / fh) < 1e-4) return [fw >> 2, fh >> 2, fw >> 3, fh >> 3];
    const scale = Math.min(bw / fw, bh / fh);
    const qw = Math.max(1, Math.round(bw / scale / 4));
    const qh = Math.max(1, Math.round(bh / scale / 4));
    return [qw, qh, Math.max(1, qw >> 1), Math.max(1, qh >> 1)];
  }

  /** The largest point this context draws, in device pixels. */
  get maxPointSize(): number {
    const range = this.gl.isContextLost() ? null : (this.gl.getParameter(this.gl.ALIASED_POINT_SIZE_RANGE) as Float32Array | null);
    return range ? range[1] : 64;
  }

  /** The largest backing store this context can draw into. */
  get maxSize(): number {
    return limitOf(this.gl);
  }

  /**
   * The largest backing store WebGL2 draws into here, asked of a context made for the purpose and let go at once, so a
   * page can size its first canvas within it: 4096 where there is no WebGL2 to ask.
   */
  static limit(): number {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return 4096;
    const max = limitOf(gl);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return max;
  }

  /**
   * Draws at a new backing store size from the next frame on, within the GPU's largest, keeping its shape: `canvas`
   * has the size it took. Only the full-size scene and text layer are made again. Setting a canvas's size clears it,
   * so the caller draws a frame before the browser next paints.
   */
  resize(w: number, h: number): void {
    if (!this.gl.isContextLost()) this.limit = limitOf(this.gl);
    const [width, height] = fitWithin(w, h, this.limit);
    if (width === this.backing[0] && height === this.backing[1]) return;
    const prevText = this.textDims;
    this.backing = [width, height];
    this.textDims = this.computeTextDims();
    this.el.width = width;
    this.el.height = height;
    const r = this.r;
    if (!r || this.gl.isContextLost()) return;
    const gl = this.gl;
    gl.deleteFramebuffer(r.scene.fb);
    gl.deleteTexture(r.scene.tex);
    r.scene = this.target(width, height);
    if (this.textDims[0] !== prevText[0] || this.textDims[1] !== prevText[1]) {
      gl.deleteTexture(r.text);
      r.text = this.textTexture(this.textDims[0], this.textDims[1]);
    }
    const [qw, qh, ew, eh] = this.bloomSizes();
    if (qw !== r.qa.w || qh !== r.qa.h) {
      for (const t of [r.qa, r.qb, r.ea, r.eb]) {
        gl.deleteFramebuffer(t.fb);
        gl.deleteTexture(t.tex);
      }
      r.qa = this.target(qw, qh);
      r.qb = this.target(qw, qh);
      r.ea = this.target(ew, eh);
      r.eb = this.target(ew, eh);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Lets go of the GL context for good, so the browser's limit on live contexts never takes another canvas's. */
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private watch(canvas: HTMLCanvasElement) {
    canvas.addEventListener("webglcontextlost", () => {
      if (canvas === this.el && this.recover()) this.paint();
    });
  }

  /** True when there is a live context with every resource built: the current one, or a new canvas's when one is due. */
  private ready(): boolean {
    return (!!this.r && !this.gl.isContextLost()) || this.recover();
  }

  private recover(): boolean {
    if (this.disposed || this.failed) return false;
    if (this.r && !this.gl.isContextLost()) return true;
    const now = performance.now();
    this.swaps = this.swaps.filter((t) => now - t < CAP_WINDOW_MS);
    if (this.swaps.length >= RETRY_MS.length) {
      this.fail();
      return false;
    }
    const due = (this.swaps.length ? this.swaps[this.swaps.length - 1] : -Infinity) + RETRY_MS[this.swaps.length];
    if (now < due) {
      this.later(due - now);
      return false;
    }
    this.swaps.push(now);
    if (this.replace()) return true;
    this.later(RETRY_MS[this.swaps.length] ?? 0);
    return false;
  }

  private later(ms: number) {
    if (this.timer) return;
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      if (this.recover()) this.paint();
    }, ms);
  }

  /** Puts a fresh canvas where the current one is, with the same attributes, and builds every resource in its context. */
  private replace(): boolean {
    const fresh = this.el.cloneNode(false) as HTMLCanvasElement;
    this.el.replaceWith(fresh);
    this.el = fresh;
    this.r = null;
    this.watch(fresh);
    const gl = fresh.getContext("webgl2", ATTRIBUTES);
    if (!gl) return false;
    this.gl = gl;
    if (!this.build()) return false;
    if (this.lastText) this.upload(this.lastText);
    return true;
  }

  private fail() {
    this.failed = true;
    clearTimeout(this.timer);
    this.el.dispatchEvent(new CustomEvent(WEBGL_FAILED, { bubbles: true, detail: "WebGL2 keeps failing in this browser." }));
  }

  /** Builds every resource in the current context; false when the context is lost before or while it builds. */
  private build(): boolean {
    this.r = null;
    try {
      const r = this.resources();
      if (!this.gl.isContextLost()) this.r = r;
    } catch (err) {
      if (!this.gl.isContextLost()) throw err;
    }
    return !!this.r;
  }

  private resources(): Resources {
    const gl = this.gl;
    this.limit = limitOf(gl);
    this.backing = fitWithin(this.backing[0], this.backing[1], this.limit);
    this.textDims = this.computeTextDims();
    const [width, height] = this.backing;
    const [qw, qh, ew, eh] = this.bloomSizes();
    this.canvas.width = width;
    this.canvas.height = height;
    gl.getExtension("EXT_color_buffer_float");
    gl.getExtension("EXT_color_buffer_half_float");

    const pointProg = program(gl, POINT_VS, POINT_FS);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, this.capacity * FLOATS_PER_POINT * 4, gl.DYNAMIC_DRAW);
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const stride = FLOATS_PER_POINT * 4;
    const attr = (name: string, size: number, offset: number) => {
      const loc = gl.getAttribLocation(pointProg, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset * 4);
    };
    attr("aPos", 2, 0);
    attr("aSize", 1, 2);
    attr("aCol", 3, 3);
    gl.bindVertexArray(null);

    const downProg = program(gl, QUAD_VS, DOWN_FS);
    const reduceProg = program(gl, QUAD_VS, REDUCE_FS);
    const blurProg = program(gl, QUAD_VS, BLUR_FS);
    const compProg = program(gl, QUAD_VS, COMPOSITE_FS);
    const res: Resources = {
      pointProg,
      downProg,
      reduceProg,
      blurProg,
      compProg,
      u: {
        pointRes: gl.getUniformLocation(pointProg, "uRes"),
        pointFrame: gl.getUniformLocation(pointProg, "uFrame"),
        pointScale: gl.getUniformLocation(pointProg, "uScale"),
        downTex: gl.getUniformLocation(downProg, "uTex"),
        downTexel: gl.getUniformLocation(downProg, "uTexel"),
        reduceTex: gl.getUniformLocation(reduceProg, "uTex"),
        reduceTaps: gl.getUniformLocation(reduceProg, "uTaps"),
        reduceStep: gl.getUniformLocation(reduceProg, "uStep"),
        blurTex: gl.getUniformLocation(blurProg, "uTex"),
        blurDir: gl.getUniformLocation(blurProg, "uDir"),
        compScene: gl.getUniformLocation(compProg, "uScene"),
        compBloomA: gl.getUniformLocation(compProg, "uBloomA"),
        compBloomB: gl.getUniformLocation(compProg, "uBloomB"),
        compText: gl.getUniformLocation(compProg, "uText"),
        compExposure: gl.getUniformLocation(compProg, "uExposure"),
        compBloom: gl.getUniformLocation(compProg, "uBloom"),
        compBg: gl.getUniformLocation(compProg, "uBg"),
        compFrame: gl.getUniformLocation(compProg, "uFrame"),
        compFrameOrigin: gl.getUniformLocation(compProg, "uFrameOrigin"),
      },
      vao,
      quadVao: gl.createVertexArray()!,
      buf,
      scene: this.target(width, height),
      qa: this.target(qw, qh),
      qb: this.target(qw, qh),
      ea: this.target(ew, eh),
      eb: this.target(ew, eh),
      text: this.textTexture(this.textDims[0], this.textDims[1]),
    };
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return res;
  }

  /**
   * A render target: half-float where the GPU can render to it, else 8-bit. A target the GPU calls incomplete in both
   * is an error, unless the context was lost meanwhile.
   */
  private target(w: number, h: number): Target {
    const gl = this.gl;
    const formats = gl.getExtension("EXT_color_buffer_float") ? [[gl.RGBA16F, gl.HALF_FLOAT], [gl.RGBA8, gl.UNSIGNED_BYTE]] : [[gl.RGBA8, gl.UNSIGNED_BYTE]];
    for (const [internal, type] of formats) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, gl.RGBA, type, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (gl.isContextLost() || gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) return { fb, tex, w, h };
      gl.deleteFramebuffer(fb);
      gl.deleteTexture(tex);
    }
    throw new Error(`the GPU cannot draw into a ${w} × ${h} target`);
  }

  private textTexture(w: number, h: number): WebGLTexture {
    const gl = this.gl;
    const text = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, text);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return text;
  }

  /**
   * Type is rasterised on a CPU canvas, which renders identically on every load, then composited here. With `rows`, only
   * those [first, end) ranges of rows are uploaded, the rest of the texture already holding the source's pixels; a context
   * made again uploads the whole source.
   */
  uploadText(source: HTMLCanvasElement, rows?: [number, number][]): void {
    const fresh = this.lastText !== source;
    this.lastText = source;
    if (rows && !rows.length && !fresh) return;
    if (this.ready()) this.upload(source, fresh ? undefined : rows);
  }

  /** Makes a lost context again where one is due, so `canvas` has the size the next frame draws at. */
  ensure(): void {
    this.ready();
  }

  private upload(source: HTMLCanvasElement, rows?: [number, number][]): void {
    if (source.width !== this.textDims[0] || source.height !== this.textDims[1]) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.r!.text);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    if (!rows) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    else {
      for (const [y0, y1] of rows) {
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y0);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, source.width, y1 - y0, gl.RGBA, gl.UNSIGNED_BYTE, source);
      }
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  readPixels(): Uint8Array {
    const gl = this.gl;
    const out = new Uint8Array(this.canvas.width * this.canvas.height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, this.canvas.width, this.canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  }

  draw(data: Float32Array, count: number, p: FrameParams): void {
    this.lastFrame = { data, count, p };
    if (this.ready()) this.paint();
  }

  /** Draws the last frame given to draw(). */
  private paint(): void {
    if (!this.lastFrame || !this.r) return;
    const { data, count, p } = this.lastFrame;
    const gl = this.gl;
    const r = this.r;
    const n = Math.min(count, this.capacity);
    gl.disable(gl.DEPTH_TEST);

    gl.bindFramebuffer(gl.FRAMEBUFFER, r.scene.fb);
    gl.viewport(0, 0, r.scene.w, r.scene.h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const [fx, fy, fwFrac, fhFrac, scale] = this.frameRect();
    if (n > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(r.pointProg);
      gl.uniform2f(r.u.pointRes, this.frame[0], this.frame[1]);
      gl.uniform4f(r.u.pointFrame, fx, fy, fwFrac, fhFrac);
      gl.uniform1f(r.u.pointScale, scale);
      gl.bindBuffer(gl.ARRAY_BUFFER, r.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * FLOATS_PER_POINT);
      gl.bindVertexArray(r.vao);
      gl.drawArrays(gl.POINTS, 0, n);
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
    }

    gl.bindVertexArray(r.quadVao);
    if (r.scene.w === r.qa.w * 4 && r.scene.h === r.qa.h * 4) this.pass(r.downProg, r.u.downTex, r.scene, r.qa, r.u.downTexel, 1 / r.scene.w, 1 / r.scene.h);
    else {
      const ratio = Math.max(r.scene.w / r.qa.w, r.scene.h / r.qa.h);
      const taps = Math.min(8, Math.max(1, Math.ceil(ratio / 2)));
      gl.useProgram(r.reduceProg);
      gl.uniform1i(r.u.reduceTaps, taps);
      this.pass(r.reduceProg, r.u.reduceTex, r.scene, r.qa, r.u.reduceStep, 1 / (r.qa.w * taps), 1 / (r.qa.h * taps));
    }
    this.pass(r.blurProg, r.u.blurTex, r.qa, r.qb, r.u.blurDir, 1 / r.qa.w, 0);
    this.pass(r.blurProg, r.u.blurTex, r.qb, r.qa, r.u.blurDir, 0, 1 / r.qa.h);
    this.pass(r.downProg, r.u.downTex, r.qa, r.ea, r.u.downTexel, 0.5 / r.qa.w, 0.5 / r.qa.h);
    this.pass(r.blurProg, r.u.blurTex, r.ea, r.eb, r.u.blurDir, B.levels[1].radius / r.ea.w, 0);
    this.pass(r.blurProg, r.u.blurTex, r.eb, r.ea, r.u.blurDir, 0, B.levels[1].radius / r.ea.h);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(r.compProg);
    bindTex(gl, r.u.compScene, r.scene.tex, 0);
    bindTex(gl, r.u.compBloomA, r.qa.tex, 1);
    bindTex(gl, r.u.compBloomB, r.ea.tex, 2);
    bindTex(gl, r.u.compText, r.text, 3);
    gl.uniform1f(r.u.compExposure, p.exposure);
    gl.uniform1f(r.u.compBloom, p.bloom);
    gl.uniform3f(r.u.compBg, this.bg[0], this.bg[1], this.bg[2]);
    gl.uniform4f(r.u.compFrame, fx, fy, fwFrac, fhFrac);
    gl.uniform2f(r.u.compFrameOrigin, fx * this.canvas.width, fy * this.canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  private pass(prog: WebGLProgram, texLoc: WebGLUniformLocation | null, src: Target, dst: Target, vecLoc: WebGLUniformLocation | null, vx: number, vy: number): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.useProgram(prog);
    bindTex(gl, texLoc, src.tex, 0);
    gl.uniform2f(vecLoc, vx, vy);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

/** The largest width or height a texture, renderbuffer and viewport can all take; 4096 when the context is lost. */
function limitOf(gl: WebGL2RenderingContext): number {
  if (gl.isContextLost()) return 4096;
  return Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number, ...(gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array));
}

/** `w` × `h` scaled down, keeping its shape, until neither side passes `max`. */
function fitWithin(w: number, h: number, max: number): [number, number] {
  const k = Math.min(1, max / w, max / h);
  return [Math.max(1, Math.floor(w * k)), Math.max(1, Math.floor(h * k))];
}

function bindTex(gl: WebGL2RenderingContext, loc: WebGLUniformLocation | null, tex: WebGLTexture, unit: number) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.uniform1i(loc, unit);
}

function program(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader failed");
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "link failed");
  return p;
}
