import { run } from "./proc.js";

/** The engine finds every agent home itself; the command passes on only what the person asked for. */
function engineArgs(o) {
  const a = ["scan", "--out", "-", "--quiet", "--from", o.from, "--to", o.to];
  for (const d of o.claude) a.push("--claude-dir", d);
  for (const d of o.codex) a.push("--codex-dir", d);
  for (const d of o.pi) a.push("--pi-dir", d);
  if (o.sessionDir) a.push("--session-dir", o.sessionDir);
  if (o.onlyDirs) a.push("--only-dirs");
  return a;
}

/** `yieldToBrowser` lowers the engine's priority, so a browser opening the reading page beside it starts first. */
export async function scan(binary, o, { yieldToBrowser = false, sampleAgents = [] } = {}) {
  const args = engineArgs(o);
  for (const agent of sampleAgents) args.push("--sample-agent", agent);
  const sample = sampleAgents.length > 0;
  const r = await run(binary, args, { background: yieldToBrowser, stdout: "pipe" });
  if (r.code !== 0) {
    const tail = r.err.trim().split("\n").slice(-5).join("\n");
    throw new Error(`the scan failed (exit ${r.code})${tail ? `\n${tail}` : ""}`);
  }
  let document;
  try { document = JSON.parse(r.out); } catch {}
  const recap = sample ? document?.recap : document;
  if (recap?.schema !== 1) throw new Error("the scan did not return a schema 1 recap");
  const rows = sample && Array.isArray(document.sample)
    ? document.sample.slice(0, 300).filter((row) => ["claude", "codex"].includes(row?.agent) && typeof row.text === "string")
      .map(({ agent, text, context }) => ({ agent, text, context: typeof context === "string" ? context : "" })) : [];
  return { recap, json: sample ? JSON.stringify(recap, null, 2) + "\n" : r.out, sample: rows };
}
