import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { decodePng, encodeJpeg } from "../lib/jpeg.js";
import { dropStill, renderer } from "../lib/render.js";
import { checkSlot } from "../../share-link/shared/media.mjs";

/** A dark sky with bright points and a soft gradient, like the clip's first frame. */
function sky(width, height) {
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rgb.set([4 + ((y * 20) / height) | 0, 5 + ((x * 12) / width) | 0, 12 + ((y * 30) / height) | 0], (y * width + x) * 3);
  }
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  for (let i = 0; i < 3000; i++) {
    const x = (next() * width) | 0;
    const y = (next() * height) | 0;
    rgb.set([200 + ((next() * 55) | 0), 180, 140], (y * width + x) * 3);
  }
  return { width, height, rgb };
}

/** A PNG whose rows cycle through all five filters, with or without alpha. */
function png({ width, height, rgb }, alpha = false) {
  const n = alpha ? 4 : 3;
  const px = Buffer.alloc(width * height * n);
  for (let i = 0; i < width * height; i++) {
    px.set(rgb.subarray(i * 3, i * 3 + 3), i * n);
    if (alpha) px[i * n + 3] = 255;
  }
  const stride = width * n;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const f = y % 5;
    raw[y * (stride + 1)] = f;
    for (let x = 0; x < stride; x++) {
      const v = px[y * stride + x];
      const a = x >= n ? px[y * stride + x - n] : 0;
      const b = y ? px[(y - 1) * stride + x] : 0;
      const c = y && x >= n ? px[(y - 1) * stride + x - n] : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      raw[y * (stride + 1) + 1 + x] = (v - [0, a, b, (a + b) >> 1, paeth][f]) & 255;
    }
  }
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, "latin1");
    data.copy(b, 8);
    return b;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, alpha ? 6 : 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test("decodePng undoes every row filter, with and without alpha", () => {
  const img = sky(37, 23);
  for (const alpha of [false, true]) assert.deepEqual(decodePng(png(img, alpha)), img, alpha ? "RGBA" : "RGB");
});

test("decodePng refuses a corrupt PNG instead of guessing", () => {
  const good = png(sky(16, 9));
  assert.throws(() => decodePng(good.subarray(0, good.length - 30)), /PNG/, "a chunk cut short");
  const noHeader = Buffer.concat([good.subarray(0, 8), good.subarray(8 + 25)]);
  assert.throws(() => decodePng(noHeader), /PNG/, "no IHDR");
  const shortRows = png({ ...sky(16, 9), height: 9 });
  shortRows.writeUInt32BE(12, 8 + 8 + 4);
  assert.throws(() => decodePng(shortRows), /PNG/, "fewer rows than the header says");
  const wideHeader = Buffer.from(good);
  wideHeader.writeUInt32BE(17, 8 + 8);
  assert.throws(() => decodePng(wideHeader), /PNG/, "rows shorter than the header says");
});

test("the still is a plain JPEG the link accepts, close to the frame it came from", () => {
  for (const [width, height] of [[1080, 1350], [1008, 1792]]) {
    const img = sky(width, height);
    const jpeg = encodeJpeg(img, 90);
    const checked = checkSlot("still", jpeg);
    assert.ok(checked.ok, checked.error);
    assert.deepEqual([checked.width, checked.height], [width, height]);
    const ffmpeg = spawnSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { input: jpeg, maxBuffer: 64 << 20 });
    if (ffmpeg.error) {
      assert.ok(!process.env.CI, `CI must decode the still with ffmpeg: ${ffmpeg.error.message}`);
      continue;
    }
    assert.equal(ffmpeg.status, 0, String(ffmpeg.stderr));
    assert.equal(ffmpeg.stdout.length, img.rgb.length);
    let diff = 0;
    for (let i = 0; i < img.rgb.length; i++) diff += Math.abs(ffmpeg.stdout[i] - img.rgb[i]);
    assert.ok(diff / img.rgb.length < 3, `mean error ${(diff / img.rgb.length).toFixed(2)} per channel`);
  }
});

test("the still is wywo-render's first frame of the uploaded clip's shape, and leaves nothing behind", { skip: process.platform === "win32" && "the stub renderer is a script" }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "wywo-still-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const frame = join(root, "frame-source.png");
  writeFileSync(frame, png(sky(1008, 1792)));
  const log = join(root, "args.log");
  writeFileSync(join(root, "wywo-render"), `#!/usr/bin/env node
import { copyFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
writeFileSync(${JSON.stringify(log)}, JSON.stringify(args));
copyFileSync(${JSON.stringify(frame)}, args[args.indexOf("--out") + 1]);
`, { mode: 0o755 });
  const out = join(root, "out");
  const files = { wide: join(out, "while-you-were-away-2026-wide.png") };
  const render = renderer(root);
  const path = await render.still("recap.json", files, "vertical");

  const args = JSON.parse(readFileSync(log, "utf8"));
  assert.deepEqual(args.slice(0, 6), ["frame", "recap.json", "--at", "0", "--shape", "vertical"]);
  assert.equal(basename(path), "while-you-were-away-2026-first-frame.jpg");
  assert.equal(dirname(path), dirname(args[7]));
  const ownerFile = ".wywo-render-owner";
  assert.deepEqual(readdirSync(dirname(path)).sort(), [ownerFile, basename(path)], "the PNG frame is gone");
  const owner = JSON.parse(readFileSync(join(dirname(path), ownerFile), "utf8"));
  assert.equal(owner.pid, process.pid);
  assert.equal(owner.host, hostname());
  assert.match(owner.machine ?? "", /^[a-f0-9]{64}$/);
  assert.match(owner.boot ?? "", /^[a-f0-9]{64}$/);
  const checked = checkSlot("still", readFileSync(path));
  assert.ok(checked.ok && checked.width === 1008 && checked.height === 1792, checked.error);
  const next = await render.still("recap.json", files, "vertical");
  assert.notEqual(dirname(next), dirname(path));
  dropStill(next);
  assert.ok(existsSync(path));
  dropStill(path);
  assert.deepEqual(readdirSync(out), []);
});

/** A folder holding a stub wywo-render whose frame command copies `frame` to --out, or fails when `frame` is null. */
function stubRenderer(root, frame) {
  writeFileSync(join(root, "wywo-render"), `#!/usr/bin/env node
import { copyFileSync } from "node:fs";
const args = process.argv.slice(2);
${frame ? `copyFileSync(${JSON.stringify(frame)}, args[args.indexOf("--out") + 1]);` : `console.error("frame failed"); process.exit(1);`}
`, { mode: 0o755 });
  return root;
}

test("a still that cannot be made leaves no folder behind", { skip: process.platform === "win32" && "the stub renderer is a script" }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "wywo-still-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = join(root, "out");
  const files = { wide: join(out, "while-you-were-away-2026-wide.png") };
  await assert.rejects(renderer(stubRenderer(root, null)).still("recap.json", files, "feed"), /frame failed/);
  assert.deepEqual(readdirSync(out), []);
});

test("the still is removed when the command exits mid-link, by process.exit or an uncaught error", { skip: process.platform === "win32" && "the stub renderer is a script" }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "wywo-still-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const frame = join(root, "frame-source.png");
  writeFileSync(frame, png(sky(1080, 1350)));
  stubRenderer(root, frame);
  const render = fileURLToPath(new URL("../lib/render.js", import.meta.url));
  for (const [how, ending] of [["exit", "process.exit(1);"], ["throw", "throw new Error('uncaught');"]]) {
    const out = join(root, `out-${how}`);
    const script = `
const { renderer } = await import(${JSON.stringify(render)});
const files = { wide: ${JSON.stringify(join(out, "while-you-were-away-2026-wide.png"))} };
const path = await renderer(${JSON.stringify(root)}).still("recap.json", files, "feed");
console.log(path);
${ending}
`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 30_000 });
    assert.notEqual(r.status, 0, how);
    const made = r.stdout.trim();
    assert.match(made, /\.still-\d+-[A-Za-z0-9]{6}\/while-you-were-away-2026-first-frame\.jpg$/, `${how}: the still was made first (${r.stderr})`);
    assert.equal(existsSync(join(made, "..")), false, `${how}: the still's folder is gone`);
  }
});
