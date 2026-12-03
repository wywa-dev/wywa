// The numbers every share surface leads with, from a v1 recap: the story's card and Copy card, the ready post
// (the story's and the command's), and the link's page and its unfurl. Keys are safe-json's NUMBER_FIELDS.
// render-native's cards follow the same rule in Rust (card::lead); fixtures/lead.json holds both to it.
// Plain JavaScript with no imports, so the story's bundle, the command and the link host all load it.

const count = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * As the ready post picks its first line (docs/SPEC.md, Sharing): time alone, then agents at once; with no time
 * alone, agents at once; with neither, prompts. The second number is the next true one: agents at once, agent time
 * or prompts. With no agent records, prompts alone, so no surface states a number the recap doesn't have.
 */
export function headlineOf(recap) {
  const minutes = count(recap?.agentWork?.minutes);
  const alone = Math.min(minutes, count(recap?.agentWork?.minutesAlone));
  const peak = count(recap?.fleet?.peakParallel?.sessions);
  if (alone > 0) return peak >= 2 ? ["aloneMinutes", "peakParallel"] : ["aloneMinutes", "prompts"];
  if (peak >= 2) return minutes > 0 ? ["peakParallel", "agentMinutes"] : ["peakParallel", "prompts"];
  return minutes > 0 ? ["prompts", "agentMinutes"] : ["prompts"];
}

/** The value of each key in a recap: whole minutes for agent time, counts for the rest. */
export function leadValues(recap) {
  const minutes = count(recap?.agentWork?.minutes);
  const all = {
    aloneMinutes: Math.min(minutes, count(recap?.agentWork?.minutesAlone)),
    agentMinutes: minutes,
    peakParallel: count(recap?.fleet?.peakParallel?.sessions),
    prompts: count(recap?.totals?.prompts),
  };
  return headlineOf(recap).map((key) => ({ key, value: all[key] }));
}
