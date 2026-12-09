import { rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { keys, say, withForegroundInput, withPrompt } from "../term.js";
import { runHere, which } from "../proc.js";
import { buildFactsPack, scopedDossier } from "./facts-pack.js";
import { notesRequest, patternsRequest } from "./notes.js";
import { authorshipRequests } from "./voices.js";

const PROMISE = "With the smarter mode on, your own claude or codex reads a summary of your numbers and a sample of your messages. Each message and session dossier goes only to the service your agent is set up to use now, and never to a proxy or a service you haven't set up. Where wywa can't verify that service, it sends your agent no messages and no dossier.";

const PI_LINE = {
  direct: "Pi sessions stay on this machine: no Pi record shows which service received them. --pi-route family sends each to the agent whose models it used.",
  family: "Pi sessions go to the agent whose models every call in them named (--pi-route family).",
  off: "Pi sessions stay on this machine (--pi-route off).",
};

export function pickAgent(agents, active, interrupt, signal) {
  const names = Object.keys(agents);
  if (names.length === 1) return Promise.resolve(names[0]);
  return withPrompt(() => {
    if (signal?.aborted) return;
    say(`  ${active ? `Smarter mode is on with ${active}.` : "Smarter mode is off."} Choose 1 for claude, 2 for codex, or n to turn it off.`);
    return key(["1", "2", "n"], interrupt, signal).then((answer) => ({ 1: "claude", 2: "codex", n: "off" })[answer]);
  });
}

/**
 * The one question. Every answer is a key away: on, on with the names of the projects each agent already worked in,
 * off, or a look at exactly what would be sent, after which the same question stands.
 */
export function askAgent(agent, agents, scanned, interrupt, signal, piRoute = "direct", onChoice = null) {
  if (signal?.aborted) return Promise.resolve();
  return withPrompt(async () => {
    if (signal?.aborted) return;
    say(`  ${PROMISE}`);
    say(`  ${PI_LINE[piRoute] ?? PI_LINE.direct}`);
    say("  This uses your CLI's plan or API quota. The clip, cards and ready post use the local numbers.");
    const names = Object.keys(agents);
    say(`  Use your own ${names.join(" and ")} (${names.length === 1 ? "signed in" : "both signed in"} on this machine), with ${agent} writing the notes?`);
    const on = (tier) => ({ agent, agents: names, tier });
    const done = (choice) => {
      onChoice?.(choice);
      return choice;
    };
    for (;;) {
      say("  Press y to turn it on, p to turn it on with project names too, n to leave it off, or v to view exactly what is sent. [y/p/N/v]");
      const answer = await key(["y", "p", "n", "v"], interrupt, signal);
      if (answer === "y") return done(on(0));
      if (answer === "p") return done(on(1));
      if (answer === "n") return done({ agent: "off", agents: [], tier: 0 });
      if (answer !== "v") return;

      const data = await scanned;
      if (!data || signal?.aborted) return;
      const { recap } = data;
      const { sample, dossiers } = await data.evidenceFor(names);
      if (signal?.aborted) return;
      const requests = [0, 1].map((tier) => [`Facts for ${agent} ${tier ? "with project names (p)" : "without project names (y)"}`, notesRequest(buildFactsPack(recap, tier, agent)), agent]);
      for (const name of names) {
        if (dossiers?.[name]) requests.push([`Sessions dossier for ${name}, as y sends it`, patternsRequest(scopedDossier(dossiers[name], 0)), name]);
      }
      for (const request of authorshipRequests(sample, agents)) requests.push([`Message sample for ${request.agent}`, request, request.agent]);
      try { await preview(requests, signal); }
      catch {
        say("  Could not open the smarter mode preview.");
        return;
      }
      if (signal?.aborted) return;
    }
  });
}

async function preview(requests, signal) {
  const folder = await mkdtemp(join(tmpdir(), "wywo-preview-"));
  const cleanup = () => rmSync(folder, { recursive: true, force: true });
  process.once("exit", cleanup);
  try {
    const file = join(folder, "preview.txt");
    const sections = requests.map(([heading, { system, prompt, schema, history }, agent]) => {
      const where = history ? `to ${agent}, only if wywa verifies its service when it is sent` : `to ${agent}`;
      return `${heading} ${where}\n\nInstructions\n${system}\n\nInput\n${prompt}\n\nResponse schema\n${JSON.stringify(schema, null, 2)}`;
    }).join("\n\n");
    const safe = `${PROMISE}\n\n${sections}`.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, (ch) =>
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
