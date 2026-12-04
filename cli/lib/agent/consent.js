import { rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { keys, say, withForegroundInput } from "../term.js";
import { runHere, which } from "../proc.js";
import { buildFactsPack } from "./facts-pack.js";
import { notesRequest } from "./notes.js";
import { authorshipRequests } from "./voices.js";

const PROMISE = "With the smarter mode on, your own claude or codex reads a summary of your numbers and a sample of your messages. Each message goes back only to the service that already received it. Nothing goes to a service you don't already use.";

const PROXY_LIMIT = "wywa can't tell when a proxy serves a claude- or gpt- model name from somewhere else.";

export function pickAgent(agents, active, interrupt, signal) {
  const names = Object.keys(agents);
  if (names.length === 1) return Promise.resolve(names[0]);
  say(`  ${active ? `Smarter mode is on with ${active}.` : "Smarter mode is off."} Choose 1 for claude, 2 for codex, or n to turn it off.`);
  return key(["1", "2", "n"], interrupt, signal).then((answer) => ({ 1: "claude", 2: "codex", n: "off" })[answer]);
}

export async function askAgent(agent, agents, scanned, interrupt, signal) {
  if (signal?.aborted) return;
  say(`  ${PROMISE}`);
  say(`  ${PROXY_LIMIT}`);
  say("  This uses your CLI's plan or API quota. The clip, cards and ready post use the local numbers.");
  const names = Object.keys(agents);
  say(`  Use your own ${names.join(" and ")} (${names.length === 1 ? "signed in" : "both signed in"} on this machine), with ${agent} writing the notes?`);
  say("  Press y to turn it on, n to leave it off, or v to view exactly what is sent. [y/N/v]");
  const answer = await key(["y", "n", "v"], interrupt, signal);
  if (answer === "y") return { agent, agents: names, tier: 0 };
  if (answer === "n") return { agent: "off", agents: [], tier: 0 };
  if (answer !== "v") return;

  const data = await scanned;
  if (!data || signal?.aborted) return;
  const { recap } = data;
  const sample = await data.sampleFor(names);
  if (signal?.aborted) return;
  const requests = [
    ["without project details (Tier 0)", notesRequest(buildFactsPack(recap, 0, agent))],
    ["with project details (Tier 1)", notesRequest(buildFactsPack(recap, 1, agent))],
  ].map(([label, request]) => [`Facts for ${agent} ${label}`, request, agent]);
  for (const request of authorshipRequests(sample, agents)) requests.push([`Message sample for ${request.agent}`, request, request.agent]);
  try { await preview(requests, signal); }
  catch {
    say("  Could not open the smarter mode preview.");
    return;
  }
  if (signal?.aborted) return;
  say("  Include the project names, stacks, tool mix and shipping shown above? Press y to include them, s to send Tier 0, or n to leave smarter mode off. [y/s/N]");
  const tier = await key(["y", "s", "n"], interrupt, signal);
  if (tier === "y" || tier === "s") return { agent, agents: names, tier: tier === "y" ? 1 : 0 };
  if (tier === "n") return { agent: "off", agents: [], tier: 0 };
}

async function preview(requests, signal) {
  const folder = await mkdtemp(join(tmpdir(), "wywo-preview-"));
  const cleanup = () => rmSync(folder, { recursive: true, force: true });
  process.once("exit", cleanup);
  try {
    const file = join(folder, "preview.txt");
    const sections = requests.map(([heading, { system, prompt, schema }, agent]) => {
      const route = agent === "claude" ? "via your configured endpoint, if set" : "to OpenAI with your codex login";
      return `${heading} ${route}\n\nInstructions\n${system}\n\nInput\n${prompt}\n\nResponse schema\n${JSON.stringify(schema, null, 2)}`;
    }).join("\n\n");
    const safe = `${PROXY_LIMIT}\n\n${sections}`.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, (ch) =>
      `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
    await writeFile(file, safe + "\n", { mode: 0o600 });
    const [pager, ...flags] = (process.env.PAGER?.trim() || "less").split(/\s+/);
    const bin = isAbsolute(pager) ? pager : (which(pager) ?? which("less"));
    if (signal?.aborted) return;
    const result = bin ? await withForegroundInput(() => runHere(bin, [...flags, file])) : null;
    if (!signal?.aborted && result?.code !== 0) say(safe);
  } finally {
    process.removeListener("exit", cleanup);
    cleanup();
  }
}

function key(allowed, interrupt, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const end = (value) => {
      stop();
      signal?.removeEventListener("abort", abort);
      resolve(value);
    };
    const abort = () => end(undefined);
    const stop = keys((input) => {
      const ch = input[0]?.toLowerCase();
      if (input.includes("\x03")) {
        end(undefined);
        for (const key of input) if (key === "\x03") void interrupt();
      } else if (allowed.includes(ch)) end(ch);
      else if (ch === "\r" || ch === "\n") end("n");
      else if (ch === "\x1b") end(undefined);
      else return false;
    });
    signal?.addEventListener("abort", abort, { once: true });
  });
}
