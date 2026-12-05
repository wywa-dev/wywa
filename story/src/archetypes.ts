import ARCHETYPES from "../../copy/archetypes.json";

type Named = { name: string; tagline: string };
const BY_ID: Record<string, Named> = ARCHETYPES;

/** Whether the id is one of copy/archetypes.json's, the names the command and every share file know. */
export const knownArchetype = (id: unknown): id is string => typeof id === "string" && Object.hasOwn(BY_ID, id);

export function archetypeOf(id: unknown): Named {
  if (typeof id === "string" && Object.hasOwn(BY_ID, id)) return BY_ID[id];
  return { name: "Your constellation", tagline: "" };
}
