import { existsSync, rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ARCHETYPE_NAMES, facts } from "./facts.js";
import { runHere, which } from "./proc.js";
import { accent, askKey, dim, hyperlink, interactive, key, mb, muted, n, plain as plainRole, say, withForegroundInput, withPrompt } from "./term.js";

/** share-link's modules, copied into the package at build time. Only the client opens a connection. */
const safeFile = new URL("../link/shared/safe-json.mjs", import.meta.url);
const SAFE = existsSync(safeFile) ? safeFile : new URL("../../share-link/shared/safe-json.mjs", import.meta.url);
const clientFile = new URL("../link/client/upload.mjs", import.meta.url);
const CLIENT = existsSync(clientFile) ? clientFile : new URL("../../share-link/client/upload.mjs", import.meta.url);

const originFile = new URL("../link/shared/origin.mjs", import.meta.url);
const { PUBLIC_ORIGIN } = await import(existsSync(originFile) ? originFile : new URL("../../share-link/shared/origin.mjs", import.meta.url));
const ENDPOINT = process.env.WYWO_LINK_ENDPOINT ?? PUBLIC_ORIGIN;
export const linksEnabled = Boolean(ENDPOINT && ENDPOINT !== "off");
export const LINKS_OFF = "Sharing links is off.";

export function linkHost() {
  if (!linksEnabled) return null;
  try { return new URL(ENDPOINT).host; } catch { return ENDPOINT; }
}

export async function removeLink({ link, code }) {
  if (!linksEnabled) throw new Error(LINKS_OFF);
  const url = /^[A-Za-z0-9_-]{16}$/.test(link) ? new URL(`/${link}`, ENDPOINT).href : link;
  const { deleteLink } = await import(CLIENT);
  const result = await deleteLink({ url, deleteToken: code });
  if (result?.deleted !== true) throw new Error("the server did not confirm deletion");
}

/** Sizes under a megabyte in KB, as the link page's own list writes them, so a small still never reads "0.0 MB". */
const size = (bytes) => (bytes >= 1e6 ? mb(bytes) : `${bytes ? Math.max(1, Math.round(bytes / 1024)) : 0} KB`);

/** What the list calls a file that is not in the person's folder. */
const LABELS = { still: "the clip's first frame" };

function plainNumbersLine(share) {
  const nums = share?.numbers ?? {};
  const parts = [];
  if (nums.aloneMinutes > 0) {
    parts.push(nums.aloneMinutes < 60
      ? `${n(nums.aloneMinutes)} ${nums.aloneMinutes === 1 ? "minute" : "minutes"} without you`
      : `${n(Math.round(nums.aloneMinutes / 60))} ${Math.round(nums.aloneMinutes / 60) === 1 ? "hour" : "hours"} without you`);
  } else if (nums.agentMinutes > 0) {
    parts.push(nums.agentMinutes < 60
      ? `${n(nums.agentMinutes)} agent ${nums.agentMinutes === 1 ? "minute" : "minutes"}`
      : `${n(Math.round(nums.agentMinutes / 60))} agent ${Math.round(nums.agentMinutes / 60) === 1 ? "hour" : "hours"}`);
  } else if (nums.prompts > 0) {
    parts.push(`${n(nums.prompts)} ${nums.prompts === 1 ? "prompt" : "prompts"}`);
  }
  if (nums.peakParallel > 1) parts.push(`${n(nums.peakParallel)} at once`);
  const arch = share?.archetype && ARCHETYPE_NAMES[share.archetype];
  if (arch) parts.push(arch);
  if (share?.year) parts.push(String(share.year));
  return parts.join(" · ");
}

function exactManifestLines(snapshot, styled = false) {
  const lines = [];
  lines.push("  A full share link uploads these files:");
  for (const f of snapshot.files) {
    const label = (LABELS[f.slot] ?? basename(f.path)).padEnd(40);
    lines.push(`    ${label} ${styled ? dim(size(f.bytes.length)) : size(f.bytes.length)}`);
  }
  lines.push("    and these numbers, which the link page shows:");
  for (const l of JSON.stringify(snapshot.share, null, 2).split("\n")) {
    lines.push(`      ${styled ? dim(l) : l}`);
  }
  lines.push(`  ${styled ? dim("No history, project names or recap.") : "No history, project names or recap."}`);
  return lines;
}

function pagerCmd() {
  const raw = (process.env.PAGER ?? "").trim();
  if (raw) {
    const [cmd, ...args] = raw.split(/\s+/);
    if (cmd && (cmd.includes("/") || which(cmd))) return { cmd, args };
  }
  const less = which("less");
  if (less) return { cmd: less, args: ["-R"] };
  const more = which("more");
  if (more) return { cmd: more, args: [] };
  return null;
}

async function viewExactManifest(snapshot, write) {
  const text = exactManifestLines(snapshot, false).join("\n") + "\n";
  const pager = pagerCmd();
  if (!pager) {
    write("");
    for (const l of exactManifestLines(snapshot, true)) write(l);
    write("");
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), "wywa-link-preview-"));
  const file = join(dir, "upload-manifest.txt");
  try {
    await writeFile(file, text, { mode: 0o600 });
    await withForegroundInput(() => runHere(pager.cmd, [...pager.args, file]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Lists what would upload, asks (unless explicit `yes` was passed), and uploads the same snapshot. */
export async function makeLink(files, recap, { yes = false, plain = false, quiet = false, interrupt = null, onRefused = null, onBeforeCommit = null } = {}) {
  const write = quiet ? () => {} : plain ? (line = "") => process.stdout.write(line + "\n") : say;
  if (!quiet) write("");
  const { shareFromRecap } = await import(SAFE);
  const { snapshotUpload } = await import(new URL("prepare.mjs", CLIENT));
  const share = shareFromRecap(recap, { headline: facts(recap).lead });
  const snapshot = await snapshotUpload({ files, share }).catch((e) => {
    const measured = e.bytes === undefined ? "" : ` (${size(e.bytes)})`;
    const reason = `No link: ${e.details?.join("; ") || e.message}${measured}. Nothing was uploaded.`;
    onRefused?.(reason);
    if (!quiet) {
      if (plain) process.stderr.write(`wywa: ${reason}\n`);
      else say(`  ${muted(reason)}`);
    }
    return null;
  });
  if (!snapshot) return null;

  const host = new URL(ENDPOINT).host;
  if (!yes) {
    const approved = await withPrompt(async () => {
      const clipEntry = snapshot.files.find((f) => f.slot === "clip");
      const stillEntry = snapshot.files.find((f) => f.slot === "still");
      const cardEntries = snapshot.files.filter((f) => ["wide", "story", "feed"].includes(f.slot));
      const cardBytes = cardEntries.reduce((sum, f) => sum + f.bytes.length, 0);
      const numSummary = plainNumbersLine(snapshot.share);

      write(`  ${plainRole(`Make a share link? This uploads to ${host}:`)}`);
      write("");
      if (clipEntry) {
        write(`    ${muted("clip".padEnd(10))}${plainRole(basename(clipEntry.path).padEnd(36))}${muted(size(clipEntry.bytes.length))}`);
      }
      if (stillEntry) {
        write(`    ${muted("poster".padEnd(10))}${plainRole(LABELS.still.padEnd(36))}${muted(size(stillEntry.bytes.length))}`);
      }
      if (cardEntries.length) {
        const names = cardEntries.map((f) => f.slot);
        const cardLabel = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
        write(`    ${muted("cards".padEnd(10))}${plainRole(cardLabel.padEnd(36))}${muted(size(cardBytes))}`);
      }
      if (numSummary) {
        write(`    ${muted("numbers".padEnd(10))}${plainRole(numSummary)}`);
      }
      write("");
      write(`  ${muted("Nothing from your history, no project names, no data file.")}`);

      while (true) {
        const res = await askKey({
          prompt: `  ${muted("Press ")}${key("v")}${muted(" to see the exact upload, ")}${key("y")}${muted(" to upload, ")}${key("n")}${muted(" to cancel.")}  `,
          choices: ["v", "y", "n"],
          defaultChoice: "n",
          interrupt,
        });
        if (res.interrupted) return false;
        if (res.key === "v") {
          await viewExactManifest(snapshot, write);
          continue;
        }
        if (res.key === "y") return true;
        write(`  ${muted("Nothing was uploaded.")}`);
        return false;
      }
    });
    if (!approved) return null;
  } else {
    for (const l of exactManifestLines(snapshot, !plain)) write(l);
  }
  const { createLink } = await import(CLIENT);
  const r = await createLink({
    endpoint: ENDPOINT,
    snapshot,
    beforeCommit: (info) => {
      onBeforeCommit?.(info);
      if (!quiet) printDeleteCommand(info, write, plain);
    },
  });
  if (!quiet) {
    write("");
    write(`  ${plain ? `✦ ${r.url}` : hyperlink(r.url, accent(`✦ ${r.url}`))}`);
    write("");
    write(`  ${muted("Once someone posts the link, X, Bluesky and LinkedIn keep their own copy")}`);
    write(`  ${muted("of the card. Deleting the link doesn't remove theirs.")}`);
  }
  return r;
}

function printDeleteCommand({ url, deleteToken }, write = say, plain = false) {
  write("");
  write(`  ${muted("To delete it later (this code is shown only once):")}`);
  write(`    ${plain ? `npx wywa --delete ${url} ${deleteToken}` : key(`npx wywa --delete ${url} ${deleteToken}`)}`);
}

export function postLinks(recap, wide) {
  let fullLink;
  let cardPost;
  return {
    useFullLink(link) {
      if (link) fullLink = link.url;
    },
    hasFullLink() {
      return Boolean(fullLink);
    },
    async url({ allowPreview = true } = {}) {
      if (!interactive || !linksEnabled) return null;
      if (fullLink) return fullLink;
      if (!allowPreview) return null;
      cardPost ??= uploadCard(recap, wide).catch(() => {
        cardPost = null;
        return null;
      });
      const card = await cardPost;
      return fullLink ?? card?.url ?? null;
    },
  };
}

async function uploadCard(recap, wide) {
  const { shareFromRecap } = await import(SAFE);
  const { createLink } = await import(CLIENT);
  const kind = "card";
  const share = shareFromRecap(recap, { kind });
  return createLink({
    endpoint: ENDPOINT, kind, share, files: { wide },
    budgetMs: 4000, cleanupTimeoutMs: 500, beforeCommit: printDeleteCommand,
  });
}
