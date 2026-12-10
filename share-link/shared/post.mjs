export const POST_UPLOAD_PROMISE = "Posting with a preview card asks first and uploads only the wide card, the 3 numbers in your post, the year and the constellation.";

export function postHeadlineKeys([first, second]) {
  if (first === "aloneMinutes") return second === "peakParallel" ? [first, second] : [first];
  if (first === "peakParallel") return second === "agentMinutes" ? [first, second] : [first];
  return ["prompts"];
}

function hours(min) {
  if (min > 0 && min < 60) return `${min.toLocaleString("en-US")} ${min === 1 ? "minute" : "minutes"}`;
  const h = Math.round(min / 60);
  return `${h.toLocaleString("en-US")} ${h === 1 ? "hour" : "hours"}`;
}

export function postHeadline(numbers, lead) {
  const [a, b] = postHeadlineKeys(lead);
  if (a === "aloneMinutes") {
    const tail = b ? `, ${numbers.peakParallel.toLocaleString("en-US")} at once at their peak` : "";
    return `While I was AFK, my agents worked ${hours(numbers.aloneMinutes)} without me${tail}.`;
  }
  if (a === "peakParallel") {
    const tail = b ? ` and worked ${hours(numbers.agentMinutes)}` : "";
    return `My agents ran ${numbers.peakParallel.toLocaleString("en-US")} at once${tail}.`;
  }
  return `${numbers.prompts.toLocaleString("en-US")} prompts to my coding agents.`;
}

export const composeUrls = (text) => ({
  x: `https://x.com/intent/post?text=${encodeURIComponent(text)}`,
  bluesky: `https://bsky.app/intent/compose?text=${encodeURIComponent(text)}`,
});
