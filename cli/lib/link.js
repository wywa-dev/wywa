import { existsSync } from "node:fs";
import { basename } from "node:path";
import { facts } from "./facts.js";
import { ask, bold, dim, hyperlink, interactive, mb, say, star, warm, withPrompt } from "./term.js";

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

/** Lists exactly what would upload, asks (unless explicit `yes` was passed), and uploads the same snapshot. */
export async function makeLink(files, recap, { yes = false, plain = false } = {}) {
  const write = plain ? (line = "") => process.stdout.write(line + "\n") : say;
  write("");
  const { shareFromRecap } = await import(SAFE);
  const { snapshotUpload } = await import(new URL("prepare.mjs", CLIENT));
  const share = shareFromRecap(recap, { headline: facts(recap).lead });
  const snapshot = await snapshotUpload({ files, share }).catch((e) => {
    const measured = e.bytes === undefined ? "" : ` (${size(e.bytes)})`;
    write(`  ${dim(`No link: ${e.details?.join("; ") || e.message}${measured}. Nothing was uploaded.`)}`);
    return null;
  });
  if (!snapshot) return null;
  const printManifest = () => {
    write(`  ${bold(star("A full share link uploads these files:"))}`);
    for (const f of snapshot.files) write(`    ${(LABELS[f.slot] ?? basename(f.path)).padEnd(40)} ${dim(size(f.bytes.length))}`);
    write("    and these numbers, which the link page shows:");
    for (const l of JSON.stringify(snapshot.share, null, 2).split("\n")) write(`      ${dim(l)}`);
    write(`  ${dim("No history, project names or recap.")}`);
  };
  if (!yes) {
    const approved = await withPrompt(async () => {
      printManifest();
      const answer = await ask(`\n  Upload to ${new URL(ENDPOINT).host} and make a link? ${dim("[y/N]")} `);
      if (!/^y(es)?$/i.test(answer)) {
        write(`  ${dim("Nothing was uploaded.")}`);
        return false;
      }
      return true;
    });
    if (!approved) return null;
  } else {
    printManifest();
  }
  const { createLink } = await import(CLIENT);
  const r = await createLink({
    endpoint: ENDPOINT,
    snapshot,
    beforeCommit: (info) => printDeleteCommand(info, write),
  });
  write("");
  write(`  ${warm("✦")} ${plain ? r.url : hyperlink(r.url, star(r.url))}`);
  write(`  ${dim("Once a post shows the link's preview, X, Bluesky and LinkedIn keep their own copy of the wide card; deleting the link does not remove it.")}`);
  return r;
}

function printDeleteCommand({ url, deleteToken }, write = say) {
  write(`\n  ${dim("Keep this command to delete the link. The code is shown only once.")}\n  npx wywa --delete ${url} ${deleteToken}\n`);
}

export function postLinks(recap, wide) {
  let fullLink;
  let cardPost;
  return {
    useFullLink(link) {
      if (link) fullLink = link.url;
    },
    async url() {
      if (!interactive || !linksEnabled) return null;
      if (fullLink) return fullLink;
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
