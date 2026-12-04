import { existsSync } from "node:fs";
import { basename } from "node:path";
import { facts } from "./facts.js";
import { ask, bold, dim, mb, say, star, warm } from "./term.js";

/** share-link's modules, copied into the package at build time. Only the client opens a connection. */
const SAFE = "../link/shared/safe-json.mjs";
const PREPARE = "../link/client/prepare.mjs";
const CLIENT = "../link/client/upload.mjs";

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

/** Lists exactly what would upload, asks, and loads the client to upload only on a yes. The link leads with the post's numbers. */
export async function makeLink(files, recap) {
  say("");
  const { shareFromRecap } = await import(SAFE);
  const { snapshotUpload } = await import(PREPARE);
  const share = shareFromRecap(recap, { headline: facts(recap).lead });
  const snapshot = await snapshotUpload({ files, share }).catch((e) => {
    const measured = e.bytes === undefined ? "" : ` (${size(e.bytes)})`;
    say(`  ${dim(`No link: ${e.details?.join("; ") || e.message}${measured}. Nothing was uploaded.`)}`);
    return null;
  });
  if (!snapshot) return null;
  say(`  ${bold(star("A link uploads exactly these files:"))}`);
  for (const f of snapshot.files) say(`    ${(LABELS[f.slot] ?? basename(f.path)).padEnd(40)} ${dim(size(f.bytes.length))}`);
  say("    and these numbers, which the link page shows:");
  for (const l of JSON.stringify(snapshot.share, null, 2).split("\n")) say(`      ${dim(l)}`);
  say(`  ${dim("Nothing else: no history, no project names, no recap.")}`);
  const answer = await ask(`\n  Upload to ${new URL(ENDPOINT).host} and make a link? ${dim("[y/N]")} `);
  if (!/^y(es)?$/i.test(answer)) {
    say(`  ${dim("Nothing was uploaded.")}`);
    return null;
  }
  const { createLink } = await import(CLIENT);
  const r = await createLink({
    endpoint: ENDPOINT,
    snapshot,
    beforeCommit({ url, deleteToken }) {
      say("");
      say(`  ${dim("Keep this command to delete the link, even if publishing is interrupted. The code is shown only once.")}`);
      say(`  npx wywa --delete ${url} ${deleteToken}`);
    },
  });
  say("");
  say(`  ${warm("✦")} ${star(r.url)}`);
  say(`  ${dim("Once a post shows the link's preview, X, Bluesky and LinkedIn keep their own copy of the wide card; deleting the link does not remove it.")}`);
  return r;
}
