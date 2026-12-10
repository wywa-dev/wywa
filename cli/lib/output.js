import { basename } from "node:path";
import { sshScpCommand } from "./tailscale.js";
import { n, secs, tilde } from "./term.js";

export const JSON_SCHEMA = "wywa.result/2";

export function cardKind(path) {
  const name = basename(path);
  if (name.includes("-then-and-now-")) {
    if (name.endsWith("-wide.png")) return "then_and_now_wide";
    if (name.endsWith("-story.png")) return "then_and_now_story";
    if (name.endsWith("-feed.png")) return "then_and_now_feed";
    return "then_and_now";
  }
  if (name.endsWith("-wide.png")) return "wide";
  if (name.endsWith("-story.png")) return "story";
  if (name.endsWith("-feed.png")) return "feed";
  return "card";
}

function openh264ReasonCode(why) {
  if (!why) return "unavailable";
  if (/is off/i.test(why)) return "openh264_off";
  if (/said no/i.test(why)) return "openh264_declined";
  if (/--no-download/i.test(why)) return "openh264_no_download";
  if (/offline/i.test(why)) return "openh264_offline";
  if (/SHA-256|not Cisco's|intact/i.test(why)) return "openh264_mismatch";
  if (/consent|not a terminal/i.test(why)) return "openh264_consent_needed";
  return "unavailable";
}

function fmtElapsed(ms) {
  return ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${Math.max(1, Math.round(ms / 1000))} s`;
}

/** Builds the `wywa.result/2` JSON document for a successful run. */
export function buildJsonResult({
  version,
  elapsedMs,
  period,
  outDir,
  pageFile,
  recapFile,
  factsFiles = [],
  where,
  storyServer,
  serveStopsAt,
  serveTimeout,
  tunnelCmd,
  overSsh,
  sshTarget,
  scpRelPath,
  ts,
  share,
  hostSummary,
  agentNotesStatus,
  facts: f,
  sources,
  post,
  includeNumbers,
  linkResult,
}) {
  const openedMap = {
    opened: "browser",
    served: "served",
    played: "terminal",
    written: "none",
  };
  const story = {
    path: pageFile,
    opened: openedMap[where] ?? "none",
    url: storyServer?.url ?? null,
    self_contained: true,
  };
  if (storyServer) {
    story.bind = storyServer.bind;
    story.audience = storyServer.mode === "tailnet" ? "tailnet" : "this machine";
    story.stops_after_s = serveTimeout;
    if (serveStopsAt) story.stops_at = new Date(serveStopsAt).toISOString();
    if (tunnelCmd) story.tunnel = tunnelCmd;
  }

  const cards = (share.cards ?? []).map((p) => ({ kind: cardKind(p), path: p }));
  const clips = Array.from(share.clips.entries(), ([shape, path]) => ({
    shape: shape === "vertical" ? "9:16" : "4:5",
    path,
  }));
  const missing = [];
  if (!share.cardsOk && share.cardsError) {
    missing.push({ what: "cards", reason: "cards_failed", message: share.cardsError });
  }
  if (share.clipNone) {
    missing.push({ what: "clip", reason: openh264ReasonCode(share.clipNone), message: share.clipNone });
  }
  for (const err of share.clipErrors ?? []) {
    missing.push({ what: "clip", reason: "clip_failed", message: err });
  }

  const files = {
    folder: outDir,
    recap: { path: recapFile, private: true },
    cards,
    clips,
    missing,
  };
  if (factsFiles.length >= 2) {
    files.facts = { facts: factsFiles[0], schema: factsFiles[1] };
  }

  const readMachines = [{ name: "this machine" }];
  const skippedMachines = [];
  for (const res of hostSummary?.results ?? []) {
    if (res.ok) {
      readMachines.push({ name: res.host, ...(Number.isFinite(res.sessions) ? { sessions: res.sessions } : {}) });
    } else if (res.kind !== "aborted") {
      skippedMachines.push({
        name: res.host,
        kind: res.kind ?? "error",
        message: res.plainReason ?? res.reason,
        ...(res.nextCmd || res.hint ? { next: res.nextCmd ?? res.hint } : {}),
      });
    }
  }

  const warnings = [];
  if (f.claudeKeepsDays) {
    const since = f.agentWorkSince ? `Agent work starts ${f.agentWorkSince}: ` : "";
    warnings.push({
      code: "claude_retention",
      message: `${since}Claude Code keeps ${f.claudeKeepsDays} days of it. Set "cleanupPeriodDays": 365 in ~/.claude/settings.json to keep next year whole.`,
    });
  }
  for (const m of missing) {
    warnings.push({ code: m.reason, message: m.message });
  }
  for (const s of skippedMachines) {
    warnings.push({ code: `host_${s.kind}`, message: `${s.name}: ${s.message}` });
  }

  const next = [];
  if (storyServer) {
    if (storyServer.mode === "tailnet") {
      next.push({ say: "Open the story in a browser on any device on your Tailscale network.", open: storyServer.url });
    } else if (tunnelCmd) {
      next.push({ say: `Run this SSH tunnel on your laptop (or use the name you normally SSH here with), then open ${storyServer.url}.`, command: tunnelCmd });
    } else {
      next.push({ say: "Open the story in your browser.", open: storyServer.url });
    }
  } else if (where === "opened") {
    next.push({ say: "The story is open in the browser; story.html also works offline.", open: pageFile });
  } else if (overSsh) {
    next.push({
      say: "Copy story.html to your laptop (or use the name you normally SSH here with) and open it (works offline).",
      command: sshScpCommand({ host: sshTarget, path: scpRelPath }),
    });
    next.push({
      say: ts ? "Or serve it to your Tailscale devices." : "Or serve it over SSH.",
      command: ts ? `npx wywa --recap ${recapFile} --serve=tailnet` : `npx wywa --recap ${recapFile} --serve`,
    });
  } else {
    next.push({ say: "Open the story in a browser.", open: pageFile });
  }
  next.push({
    say: "To post or make a share link, run this in a terminal and press x, b or l (sharing always asks first).",
    command: `npx wywa --recap ${recapFile}`,
  });
  if (factsFiles.length >= 2) {
    next.push({
      say: "Write grounded notes matching insights-schema.json, then attach them with --insights.",
      command: `npx wywa --recap ${recapFile} --insights <notes.json>`,
    });
  }

  const numbers = includeNumbers
    ? {
        prompts: f.prompts,
        sessions: f.sessions,
        hours_without_you: f.aloneMinutes > 0 && f.aloneMinutes < 60 ? Number((f.aloneMinutes / 60).toFixed(2)) : Math.round(f.aloneMinutes / 60),
        minutes_without_you: f.aloneMinutes,
        agent_minutes: f.agentMinutes,
        peak_parallel: f.peakParallel,
        constellation: f.archetype,
        sources,
      }
    : null;

  const doc = {
    schema: JSON_SCHEMA,
    ok: true,
    version,
    elapsed_ms: Math.max(0, Math.round(elapsedMs)),
    period,
    story,
    files,
    machines: { read: readMachines, skipped: skippedMachines },
    agent_notes: agentNotesStatus,
    numbers,
    post: includeNumbers ? post : null,
    warnings,
    next,
  };
  if (linkResult) doc.link = linkResult;
  return doc;
}

/** Builds the `wywa.result/2` JSON error document for a failed run. */
export function buildJsonError({ version, elapsedMs, code, message, next = [] }) {
  return {
    schema: JSON_SCHEMA,
    ok: false,
    version,
    elapsed_ms: Math.max(0, Math.round(elapsedMs)),
    error: { code, message, next },
  };
}

/** Formats the default non-TTY plain-text relay output (REPORT §8.2). Absolute paths everywhere. */
export function formatRelayOutput({
  elapsedMs,
  outDir,
  pageFile,
  recapFile,
  factsFiles = [],
  where,
  storyServer,
  serveStopsAt,
  serveTimeout,
  tunnelCmd,
  overSsh,
  sshTarget,
  scpRelPath,
  ts,
  share,
  hostSummary,
  facts: f,
  countLine,
  post,
  includeNumbers,
  linkResult = null,
}) {
  const lines = [];
  lines.push(`while you were away: done in ${fmtElapsed(elapsedMs)}`);
  lines.push("");

  // Story block
  lines.push(`Story   ${pageFile}`);
  if (storyServer) {
    const stopsNote = serveStopsAt ? `stops in ${serveTimeout} s, at ${new Date(serveStopsAt).toISOString()}` : `stops in ${serveTimeout} s`;
    if (storyServer.mode === "tailnet") {
      lines.push(`        served for your Tailscale devices (${stopsNote})`);
      lines.push(`        ${storyServer.url}`);
    } else {
      lines.push(`        served locally (${stopsNote})`);
      if (tunnelCmd) lines.push(`        ${tunnelCmd}`);
      lines.push(`        ${storyServer.url}`);
    }
  } else if (where === "opened") {
    lines.push("        opened in the browser on this machine");
  } else if (overSsh) {
    lines.push("        not opened: this machine has no browser");
  } else {
    lines.push("        not opened (--no-open)");
  }

  // Files block
  const folderLine = outDir.endsWith("/") ? outDir : `${outDir}/`;
  const parts = [];
  const nCards = share.cards?.length ?? 0;
  if (share.cardsOk && nCards > 0) parts.push(`${nCards} ${nCards === 1 ? "card" : "cards"} (PNG)`);
  const nClips = share.clips.size;
  if (nClips > 0) parts.push(`${nClips} ${nClips === 1 ? "clip" : "clips"} (MP4)`);
  parts.push("recap.json (private)");
  lines.push(`Files   ${folderLine}`);
  lines.push(`        ${parts.join(", ")}`);

  if (linkResult) {
    lines.push(`Link    ${linkResult.url}`);
    lines.push(`        delete: ${linkResult.delete_command}`);
  }

  if (factsFiles.length >= 2) {
    lines.push(`Facts   ${factsFiles[0]}`);
    lines.push(`        ${factsFiles[1]}`);
  }

  if (hostSummary?.requested) {
    const okN = hostSummary.succeeded;
    const failN = hostSummary.failed;
    if (failN > 0) {
      lines.push(`Hosts   ${okN + 1} ${okN === 0 ? "machine" : "machines"} read, ${failN} skipped`);
    } else {
      lines.push(`Hosts   ${okN + 1} machines read`);
    }
  }

  if (includeNumbers) {
    lines.push("");
    lines.push(`Numbers ${countLine}`);
    const leadBits = [];
    if (f.aloneMinutes > 0) {
      leadBits.push(f.aloneMinutes < 60 ? `${f.aloneMinutes} minutes without you` : `${n(Math.round(f.aloneMinutes / 60))} hours without you`);
    }
    if (f.peakParallel > 1) leadBits.push(`${n(f.peakParallel)} at once`);
    if (f.archetype) leadBits.push(f.archetype);
    if (leadBits.length) lines.push(`        ${leadBits.join(" · ")}`);
    lines.push("");
    const postLines = post.split("\n");
    lines.push(`Post    ${postLines[0]}`);
    for (const pl of postLines.slice(1)) lines.push(pl === "" ? "" : `        ${pl}`);
  }

  lines.push("");
  lines.push("For the person you are helping:");
  if (storyServer) {
    if (storyServer.mode === "tailnet") {
      lines.push(`- Open ${storyServer.url} in a browser on any device on their Tailscale network.`);
    } else if (tunnelCmd) {
      lines.push(`- On their laptop, run \`${tunnelCmd}\` (or use the name they normally SSH here with), then open ${storyServer.url}.`);
    } else {
      lines.push(`- Open ${storyServer.url} in their browser.`);
    }
  } else if (where === "opened") {
    lines.push("- Their story is open in their browser. It's also story.html in the");
    lines.push("  folder above and works offline.");
  } else if (overSsh) {
    lines.push(`- To watch it from a laptop: copy story.html with \`${sshScpCommand({ host: sshTarget, path: scpRelPath })}\` (or use the name they normally SSH here with) and open it (works offline),`);
    lines.push(`  or run \`npx wywa --recap ${recapFile} ${ts ? "--serve=tailnet" : "--serve"}\`.`);
  } else {
    lines.push(`- Open ${pageFile} in a browser (it works offline).`);
  }
  if (linkResult) {
    lines.push(`- A share link was published (uploading the clip, its first frame,`);
    lines.push(`  3 cards, and the numbers on them; no history, project names, or recap):`);
    lines.push(`  ${linkResult.url}`);
    lines.push(`  Keep the delete command above (shown only once). To post from their own`);
    lines.push(`  terminal, press x or b in:`);
    lines.push(`  npx wywa --recap ${recapFile}`);
  } else {
    lines.push("- To post or make a share link, they run this in their own terminal and");
    lines.push("  press x, b or l (sharing always asks first):");
    lines.push(`  npx wywa --recap ${recapFile}`);
  }
  if (factsFiles.length >= 2) {
    lines.push("- To add grounded agent notes, write JSON matching insights-schema.json and run:");
    lines.push(`  npx wywa --recap ${recapFile} --insights <notes.json>`);
  }
  if (!includeNumbers) {
    lines.push("- Their numbers are left out of this output. Add --numbers to include them.");
  }
  if (share.clipNone) {
    lines.push(`- No clip was made: ${share.clipNone}`);
  }
  return lines.join("\n") + "\n";
}

export { tilde };
