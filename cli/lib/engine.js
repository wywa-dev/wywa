import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, renameSync } from "node:fs";
import { setPriority } from "node:os";
import { isInterrupted, run, trackChild } from "./proc.js";
import { removeTemporary, retrySharing } from "./sharing.js";

/** The engine finds every agent home itself; the command passes on only what the person asked for. */
function engineArgs(subcommand, o, { salt = null } = {}) {
  const a = [subcommand, "--out", "-", "--quiet", "--from", o.from, "--to", o.to];
  if (o.fromMs !== null && o.fromMs !== undefined && o.toMs !== null && o.toMs !== undefined) {
    a.push("--from-ms", String(o.fromMs), "--to-ms", String(o.toMs));
  }
  if (subcommand === "export" && o.exactWindow) a.push("--exact-window");
  if (o.tz) a.push("--tz", o.tz);
  const useSalt = salt ?? o.exportSalt;
  if (useSalt) a.push("--salt", useSalt);
  for (const d of o.claude) a.push("--claude-dir", d);
  for (const d of o.codex) a.push("--codex-dir", d);
  for (const d of o.pi) a.push("--pi-dir", d);
  if (o.sessionDir) a.push("--session-dir", o.sessionDir);
  if (o.onlyDirs) a.push("--only-dirs");
  return a;
}

/** Exports a versioned, path-free, text-free session summary without buffering large exports in JS memory. */
export async function exportScan(binary, o, outPath = "-") {
  const args = engineArgs("export", o);
  if (outPath === "-") {
    const r = await run(binary, args, { stdout: "inherit" });
    if (r.code !== 0) {
      const tail = r.err.trim().split("\n").slice(-5).join("\n");
      const err = new Error(`the export failed (exit ${r.code})${tail ? `\n${tail}` : ""}`);
      err.exitCode = r.code === 2 ? 2 : 1;
      throw err;
    }
    return;
  }
  const tmp = `${outPath}.${randomUUID()}.tmp`;
  const fd = openSync(tmp, "wx", 0o600);
  try {
    let r;
    try {
      r = await run(binary, args, { stdout: fd });
    } finally {
      closeSync(fd);
    }
    if (r.code !== 0) {
      const tail = r.err.trim().split("\n").slice(-5).join("\n");
      const err = new Error(`the export failed (exit ${r.code})${tail ? `\n${tail}` : ""}`);
      err.exitCode = r.code === 2 ? 2 : 1;
      throw err;
    }
    retrySharing(() => renameSync(tmp, outPath));
  } finally {
    removeTemporary(tmp);
  }
}

/** `yieldToBrowser` lowers the engine's priority, so a browser opening the reading page beside it starts first. */
export async function scan(binary, o, { yieldToBrowser = false, sampleAgents = [], piRoute = "direct", imports = [], salt = null } = {}) {
  const args = engineArgs("scan", o, { salt });
  for (const file of imports) args.push("--import", file);
  for (const agent of sampleAgents) args.push("--sample-agent", agent);
  const sample = sampleAgents.length > 0;
  if (sample) args.push("--pi-route", piRoute);
  const r = await run(binary, args, { background: yieldToBrowser, stdout: "pipe" });
  if (r.code !== 0) {
    const tail = r.err.trim().split("\n").slice(-5).join("\n");
    const err = new Error(`the scan failed (exit ${r.code})${tail ? `\n${tail}` : ""}`);
    err.exitCode = r.code === 2 ? 2 : 1;
    throw err;
  }
  if (r.err) {
    for (const line of r.err.split("\n")) {
      if (line.startsWith("warning:")) process.stderr.write(`wywa: ${line}\n`);
    }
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
 * Starts a local `wrapped scan --imports-stdin` immediately so remote host exports can be fetched in parallel
 * and fed to the engine as they arrive. Invalid host exports are skipped resiliently and reported in `skippedImports`.
 */
export function startScan(binary, o, { yieldToBrowser = false, imports = [], importsStdin = true, salt = null } = {}) {
  const skippedImports = new Map();
  if (isInterrupted()) {
    const err = new Error("the scan failed (exit -1)");
    err.exitCode = 1;
    return {
      addImport() {},
      endImports() {},
      done: Promise.resolve({ ok: false, error: err, skippedImports }),
    };
  }
  const args = engineArgs("scan", o, { salt });
  for (const file of imports) args.push("--import", file);
  if (importsStdin) args.push("--imports-stdin");

  let child;
  try {
    child = spawn(binary, args, {
      stdio: [importsStdin ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (e) {
    const err = new Error(`the scan failed (exit -1)\n${e.message}`);
    err.exitCode = 1;
    return {
      addImport() {},
      endImports() {},
      done: Promise.resolve({ ok: false, error: err, skippedImports }),
    };
  }

  const untrack = trackChild(child);
  if (yieldToBrowser && child.pid) {
    try { setPriority(child.pid, 15); } catch {}
  }
  child.stdin?.on("error", () => {});

  let out = "";
  let errTail = "";
  let errBuf = "";
  let localScanMs = null;
  const warnings = [];
  const handleErrLine = (rawLine) => {
    const line = rawLine.replace(/\r$/, "");
    if (line.startsWith("import-skipped: ")) {
      try {
        const parsed = JSON.parse(line.slice("import-skipped: ".length));
        if (typeof parsed?.path === "string" && typeof parsed?.reason === "string") {
          skippedImports.set(parsed.path, parsed.reason);
          return;
        }
      } catch {}
    }
    if (line.startsWith("local-scan-ms: ")) {
      const parsed = Number(line.slice("local-scan-ms: ".length).trim());
      if (Number.isFinite(parsed) && parsed >= 0) {
        localScanMs = parsed;
        return;
      }
    }
    if (line.startsWith("warning:")) warnings.push(line);
    errTail = (errTail + line + "\n").slice(-4000);
  };

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => {
    errBuf += d;
    let nl;
    while ((nl = errBuf.indexOf("\n")) >= 0) {
      handleErrLine(errBuf.slice(0, nl));
      errBuf = errBuf.slice(nl + 1);
    }
  });

  let stdinEnded = !importsStdin;
  const addImport = (seq, path) => {
    if (stdinEnded || !child.stdin || child.stdin.destroyed || !child.stdin.writable) return;
    try {
      child.stdin.write(`${JSON.stringify({ seq, path })}\n`);
    } catch {}
  };
  const endImports = () => {
    if (stdinEnded) return;
    stdinEnded = true;
    try { child.stdin?.end(); } catch {}
  };

  const done = new Promise((resolve) => {
    let settled = false;
    const finish = (code, signal, spawnErr = null) => {
      if (settled) return;
      settled = true;
      untrack();
      stdinEnded = true;
      if (errBuf) {
        handleErrLine(errBuf);
        errBuf = "";
      }
      const exitCode = spawnErr ? -1 : (code ?? (signal ? 128 : -1));
      if (exitCode !== 0) {
        const tail = (spawnErr ? spawnErr.message : errTail).trim().split("\n").slice(-5).join("\n");
        const error = new Error(`the scan failed (exit ${exitCode})${tail ? `\n${tail}` : ""}`);
        error.exitCode = exitCode === 2 ? 2 : 1;
        resolve({ ok: false, error, skippedImports });
        return;
      }
      for (const line of warnings) {
        process.stderr.write(`wywa: ${line}\n`);
      }
      let recap;
      try { recap = JSON.parse(out); } catch {}
      if (recap?.schema !== 1) {
        const error = new Error("the scan did not return a schema 1 recap");
        error.exitCode = 1;
        resolve({ ok: false, error, skippedImports });
        return;
      }
      resolve({ ok: true, recap, json: out, skippedImports, localScanMs });
    };
    child.on("error", (e) => finish(-1, null, e));
    child.on("close", (code, signal) => finish(code, signal));
  });

  return { addImport, endImports, done };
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
