import { existsSync } from "node:fs";

/**
 * share-link/shared: the rules the story, the link page and the command all read. build.sh copies the folder into the
 * package as link/shared; a checkout reads the repo's. Pure modules; they open nothing.
 */
const load = (name) => {
  const packaged = new URL(`../link/shared/${name}`, import.meta.url);
  return import(existsSync(packaged) ? packaged : new URL(`../../share-link/shared/${name}`, import.meta.url));
};

export const synthesis = await load("synthesis.mjs");
export const check = await load("check.mjs");
