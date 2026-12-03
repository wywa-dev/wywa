import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const realScore = resolve(__dirname, "../score/src/index.ts");
const score = existsSync(realScore) && !process.env.WYWO_SCORE_STUB ? realScore : resolve(__dirname, "src/score-stub.ts");

/** The built page may load nothing and connect nowhere; the dev server still needs its client. */
const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "font-src data:",
  "img-src data: blob:",
  "media-src blob:",
  "worker-src blob:",
  "child-src blob:",
  "frame-src file:",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const csp = (): Plugin => ({
  name: "wywo-csp",
  apply: "build",
  transformIndexHtml: (html) => html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
});

export default defineConfig({
  plugins: [csp(), viteSingleFile({ removeViteModuleLoader: true })],
  resolve: { alias: { "wywo-score": score } },
  define: { __SCORE__: JSON.stringify(score === realScore ? "score" : "stub") },
  server: { port: 5311, strictPort: true, fs: { allow: [".."] } },
  worker: { format: "iife" },
  build: { assetsInlineLimit: 100_000_000, cssCodeSplit: false, target: "es2022", modulePreload: false },
});
