import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Pure constellation (docs/SPEC.md, The look): in the story's scenes text is the only mark that is not a star. No vector
 * line, outline, filled path or rectangle may come back into the code that draws them. The checks hold the drawn frames
 * to the same rule (scripts/check.ts, the type layer's `marksDrawn`).
 */
const BANNED = /\.(stroke|strokeRect|strokeText|fillRect|arc|arcTo|ellipse|rect|roundRect|lineTo|moveTo|bezierCurveTo|quadraticCurveTo|beginPath)\s*\(|\.fill\(\s*\)|\b(hairline|chip)\s*\(/g;
const src = join(import.meta.dir, "../src");
const scenes = readdirSync(join(src, "scenes")).map((f) => join(src, "scenes", f));
const strip = (code: string) => code.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
const read = (file: string) => strip(readFileSync(file, "utf8"));

/**
 * Every function a scene calls from a module outside `scenes/`, by name, and every function of that module those call
 * in turn: the code that runs when a scene draws, wherever it lives.
 */
function helpers(): { file: string; name: string; body: string }[] {
  const out = new Map<string, { file: string; name: string; body: string }>();
  for (const scene of scenes) {
    const code = read(scene);
    for (const m of code.matchAll(/import\s+(?:\*\s+as\s+(\w+)|\{([^}]*)\})\s+from\s+"\.\.\/(\w+)"/g)) {
      const file = join(src, `${m[3]}.ts`);
      const names = m[1] ? [...code.matchAll(new RegExp(`\\b${m[1]}\\.(\\w+)\\s*\\(`, "g"))].map((x) => x[1]) : m[2].split(",").map((x) => x.replace(/\btype\b/, "").trim().split(/\s+as\s+/)[0]).filter(Boolean);
      const module = read(file);
      const queue = [...new Set(names)];
      while (queue.length) {
        const name = queue.pop()!;
        if (out.has(`${file}#${name}`)) continue;
        const body = bodies(module, new RegExp(`function ${name}\\(`, "g"))[0];
        if (!body) continue;
        out.set(`${file}#${name}`, { file, name, body });
        for (const call of body.matchAll(/\b(\w+)\s*\(/g)) if (new RegExp(`function ${call[1]}\\(`).test(module)) queue.push(call[1]);
      }
    }
  }
  return [...out.values()];
}

test("the scenes draw no vector line, outline, filled path or rectangle, and nor does any helper they call", () => {
  const inScenes = scenes.flatMap((file) => [...read(file).matchAll(BANNED)].map((m) => `${file.slice(src.length + 1)}: ${m[0]}`));
  const inHelpers = helpers().flatMap((h) => [...h.body.matchAll(BANNED)].map((m) => `${h.file.slice(src.length + 1)} ${h.name}: ${m[0]}`));
  expect(helpers().length).toBeGreaterThan(20);
  expect([...inScenes, ...inHelpers]).toEqual([]);
});

/** The body of each function named `name` in `code`, by its braces. */
function bodies(code: string, name: RegExp): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(name)) {
    let depth = 0;
    let k = code.indexOf("{", m.index);
    const start = k;
    for (; k < code.length; k++) {
      if (code[k] === "{") depth++;
      else if (code[k] === "}" && --depth === 0) break;
    }
    out.push(code.slice(start, k + 1));
  }
  return out;
}

test("a frame makes no garbage per star: projectors fill one array they keep, and no fill makes a typed array", () => {
  const found = scenes.flatMap((file) => {
    const code = read(file);
    const fresh = bodies(code, /function projector\(/g).filter((b) => /return \[/.test(b)).map(() => "a projector returns a new array");
    const typed = bodies(code, /function fill\w*\(/g).flatMap((b) => [...b.matchAll(/new \w*Array\(/g)].map((m) => `a fill makes ${m[0]}`));
    return [...fresh, ...typed].map((x) => `${file.slice(src.length + 1)}: ${x}`);
  });
  expect(found).toEqual([]);
});
