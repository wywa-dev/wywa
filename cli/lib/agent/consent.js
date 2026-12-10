import { rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { askKey, key, muted, plain, say, sayBannerOnce, withForegroundInput, withPrompt, wrapLines } from "../term.js";
import { runHere, which } from "../proc.js";
import { buildFactsPack, scopedDossier } from "./facts-pack.js";
import { notesRequest, patternsRequest } from "./notes.js";
import { authorshipRequests } from "./voices.js";

const PROMISE = "With agent notes on, your own Claude Code or Codex reads a summary of your numbers and a sample of your messages. Each message and session dossier goes only to the service your agent is set up to use now, and never to a proxy or a service you haven't set up. Where wywa can't verify that service, it sends your agent no messages and no dossier.";

const AGENT_DISPLAY = { claude: "Claude Code", codex: "Codex" };
const display = (name) => AGENT_DISPLAY[name] ?? name;
const DEFAULT_PROMPT_TIMEOUT_MS = 60_000;

export function promptTimeoutMs(env = process.env) {
  const raw = env.WYWA_PROMPT_TIMEOUT_MS;
  if (raw === undefined || raw === "") return DEFAULT_PROMPT_TIMEOUT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_PROMPT_TIMEOUT_MS;
}

export function pickAgent(agents, active, interrupt, signal) {
  const names = Object.keys(agents);
  if (names.length === 1) return Promise.resolve(names[0]);
  return withPrompt(async () => {
    if (signal?.aborted) return;
    say("");
    say(`  ${plain(active ? `Agent notes are on with ${display(active)}.` : "Agent notes are off.")}`);
    say("");
    say(`    ${key("1")}  ${muted("Claude Code")}`);
    say(`    ${key("2")}  ${muted("Codex")}`);
    say(`    ${key("n")}  ${muted("turn agent notes off")}`);
    say("");
    const { key: answer } = await askKey({
      prompt: `  ${plain("Choose 1, 2 or n. Enter keeps your current setting.")}  `,
      choices: ["1", "2", "n"],
      defaultChoice: null,
      interrupt,
      signal,
      escapeValue: null,
    });
    return { 1: "claude", 2: "codex", n: "off" }[answer];
  });
}

/**
 * The first-run agent-notes question. Every answer is a single key away: on, on with project names,
 * off, or a look at exactly what would be sent, after which the same question stands.
 */
export function askAgent(agent, agents, scanned, interrupt, signal, piRoute = "direct", onChoice = null, { hasPi = false, isChange = false } = {}) {
  if (signal?.aborted) return Promise.resolve();
  return withPrompt(async () => {
    if (signal?.aborted) return;
    const names = Object.keys(agents);
    const lead = names.length === 1
      ? `${display(names[0])} is signed in here. It can write`
      : `${names.map(display).join(" and ")} are signed in here. Either can write`;
    if (!isChange) {
      sayBannerOnce();
      say(`  ${plain("One question before your story (asked once):")}`);
      say("");
    }
    const width = Math.min(74, Math.max(40, (process.stdout.columns || 80) - 4));
    const body = `${lead} a short line for each scene of your story. It reads a summary of your numbers and a sample of your messages, sends them only to the service it already uses (if wywa can't confirm that service, it sends nothing), and uses your plan's quota. Your clip, cards and post never use its words.`;
    for (const line of wrapLines(body, width)) say(`  ${muted(line)}`);
    if (hasPi) {
      const piNote = piRoute === "family"
        ? "Pi sessions go to the agent whose models they used (--pi-route family)."
        : "Pi sessions stay on this machine.";
      for (const line of wrapLines(piNote, width)) say(`  ${muted(line)}`);
    }
    say("");
    say(`    ${key("y")}  ${muted(`yes, ${display(agent)} writes the notes`)}`);
    say(`    ${key("p")}  ${muted("yes, and it may name your projects")}`);
    say(`    ${key("n")}  ${muted("no thanks")}`);
    say(`    ${key("v")}  ${muted("show me exactly what would be sent")}`);
    say("");
    const on = (tier) => ({ agent, agents: names, tier });
    const done = (choice) => {
      onChoice?.(choice);
      return choice;
    };
    const timeout = isChange ? 0 : promptTimeoutMs();
    for (;;) {
      const { key: answer, timedOut } = await askKey({
        prompt: `  ${plain("Choose y, p, n or v. Enter means no.")}  `,
        choices: ["y", "p", "n", "v"],
        defaultChoice: "n",
        timeoutMs: timeout,
        interrupt,
        signal,
        escapeValue: undefined,
      });
      if (answer === "y") {
        say(`  ${muted(`Agent notes: on with ${display(agent)}.${isChange ? "" : " Press a on the next screen to change it."}`)}`);
        return done(on(0));
      }
      if (answer === "p") {
        say(`  ${muted(`Agent notes: on with ${display(agent)}.${isChange ? "" : " Press a on the next screen to change it."}`)}`);
        return done(on(1));
      }
      if (answer === "n") {
        if (timedOut) {
          const timeoutSecs = Math.max(1, Math.round(timeout / 1000));
          say(`  ${muted(`No answer after ${timeoutSecs} s; continuing with agent notes off.`)}`);
          return done({ agent: "off", agents: [], tier: 0, timedOut: true });
        }
        say(`  ${muted(`Agent notes: off.${isChange ? "" : " Press a on the next screen to change it."}`)}`);
        return done({ agent: "off", agents: [], tier: 0 });
      }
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
        say(`  ${muted("Could not open the agent notes preview.")}`);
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
