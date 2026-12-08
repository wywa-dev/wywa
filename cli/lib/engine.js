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
export async function scan(binary, o, { yieldToBrowser = false, sampleAgents = [], piRoute = "direct" } = {}) {
  const args = engineArgs(o);
  for (const agent of sampleAgents) args.push("--sample-agent", agent);
  const sample = sampleAgents.length > 0;
  if (sample) args.push("--pi-route", piRoute);
  const r = await run(binary, args, { background: yieldToBrowser, stdout: "pipe" });
  if (r.code !== 0) {
    const tail = r.err.trim().split("\n").slice(-5).join("\n");
    throw new Error(`the scan failed (exit ${r.code})${tail ? `\n${tail}` : ""}`);
  }
  let document;
  try { document = JSON.parse(r.out); } catch {}
  const recap = sample ? document?.recap : document;
  if (recap?.schema !== 1) throw new Error("the scan did not return a schema 1 recap");
  // The engine caps the sample (engine/src/sample.rs, SIZE) and gives each row to the agent asked to judge it.
  const rows = sample && Array.isArray(document.sample)
    ? document.sample.filter((row) => ["claude", "codex"].includes(row?.agent) && typeof row.text === "string")
      .map(({ agent, text, context }) => ({ agent, text, context: typeof context === "string" ? context : "" })) : [];
  // One dossier for each agent asked for, built by the engine from that agent's own sessions.
  const dossiers = Object.fromEntries((sample && Array.isArray(document.dossiers) ? document.dossiers : [])
    .filter((d) => d && typeof d === "object" && sampleAgents.includes(d.route)).map((d) => [d.route, d]));
  return { recap, json: sample ? JSON.stringify(recap, null, 2) + "\n" : r.out, sample: rows, dossiers };
}

/**
 * What each agent may read, its sampled messages and its dossier: a scan of only the homes its own calls use
 * (`service.agentHome`), so a session recorded under any other home, a proxy profile's, T3's or another app's, never
 * reaches it, whatever its models say. Pi's sessions join only under the person's "family" route, as before.
 */
export function evidenceScan(binary, o, agents, homes, { piRoute = "direct", pi = [], yieldToBrowser = true } = {}) {
  const dirs = { from: o.from, to: o.to, onlyDirs: true, pi: piRoute === "family" ? pi : [] };
  for (const agent of ["claude", "codex"]) dirs[agent] = agents.includes(agent) ? [homes[agent]] : [];
  return scan(binary, dirs, { yieldToBrowser, sampleAgents: agents, piRoute });
}
