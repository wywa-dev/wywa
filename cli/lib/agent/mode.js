import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readSettings, saveSetting, settingsFile } from "../settings.js";
import { interactive, say } from "../term.js";
import { identifyRecap, insightsCache } from "./cache.js";
import { askAgent, pickAgent } from "./consent.js";
import { buildFactsPack } from "./facts-pack.js";
import { emptyInsights, groundInsights } from "./grounding.js";
import { CALLER_NOTES_SCHEMA, notesRequest } from "./notes.js";
import { AGENTS, availableAgents, runAgent } from "./runner.js";
import { authorshipRequests, refineVoices } from "./voices.js";

export function smarterMode(options, home, onChange, interrupt) {
  const caller = options.factsOut || options.insights || process.env.CLAUDECODE || process.env.CODEX_THREAD_ID || process.env.T3CODE_THREAD_ID;
  const isClaude = Boolean(process.env.CLAUDECODE);
  const isCodex = Boolean(process.env.CODEX_THREAD_ID);
  const callerAgent = isClaude === isCodex ? undefined : isClaude ? "claude" : "codex";
  const file = settingsFile(process.env, home);
  const settings = readSettings(file);
  const stored = settings.values?.agent;
  let warned = false;
  const storedScope = Array.isArray(stored?.agents) ? stored.agents : [stored?.agent];
  let pref = !caller && [...AGENTS, "off"].includes(stored?.agent)
    ? { agent: stored.agent, agents: AGENTS.filter((agent) => storedScope.includes(agent)), tier: stored.tier === 1 ? 1 : 0 }
    : null;
  let data;
  let agents = {};
  let cache;
  let saved = {};
  let work = Promise.resolve();
  let activeRun;
  let settled = false;
  let abandoned = false;
  let resolveScan;
  const scanned = new Promise((resolve) => { resolveScan = resolve; });
  const offer = new AbortController();
  const checking = new AbortController();
  const enabled = () => pref && AGENTS.includes(pref.agent);

  function warnSettings() {
    if (warned) return;
    warned = true;
    process.stderr.write("wywa: could not read or save the smarter mode choice in settings.json.\n");
  }

  function choose(value) {
    if (!value || abandoned) return;
    pref = value;
    try { saveSetting(file, "agent", value); }
    catch { warnSettings(); }
    if (data) {
      loadCache();
      onChange();
    }
  }

  if (!caller && settings.error) warnSettings();
  if (!caller && options.agent) choose({ agent: options.agent, agents: AGENTS.filter((agent) => agent === options.agent), tier: 0 });
  const discover = !caller && pref?.agent !== "off" && (interactive || enabled()) ? availableAgents(checking.signal) : Promise.resolve({});
  const initial = discover.then(async (signedIn) => {
    if (abandoned) return;
    agents = signedIn;
    if (!pref && interactive && Object.keys(agents).length) {
      choose(await askAgent(Object.keys(agents)[0], agents, scanned, interrupt, offer.signal));
    }
    if (!enabled()) return;
    if (!agents[pref.agent] && options.agent) say(`  ${pref.agent} is unavailable or signed out. The story will use the local numbers.`);
    if (await scanned) start();
  }).catch(() => {});

  function loadCache() {
    activeRun?.abort();
    activeRun = null;
    settled = false;
    cache = enabled() ? insightsCache(home, data.identity, pref) : null;
    saved = cache?.read() ?? {};
  }

  function start() {
    if (abandoned) return;
    const pack = buildFactsPack(data.recap, pref.tier, pref.agent);
    if (!agents[pref.agent] || (!pack.totals.prompts && !pack.totals.sessions)) {
      settled = true;
      onChange();
      return;
    }
    const controller = new AbortController();
    activeRun?.abort();
    activeRun = controller;
    const signal = controller.signal;
    const { agent, tier } = pref;
    const { recap, identity } = data;
    const scope = Object.fromEntries(pref.agents.filter((name) => agents[name]).map((name) => [name, agents[name]]));
    const deadline = !interactive ? setTimeout(() => controller.abort(), 19_250) : null;
    const isCurrent = () => !abandoned && activeRun === controller;
    const update = (patch, merge) => {
      if (!isCurrent()) return;
      saved = { ...saved, ...patch, insights: merge(saved.insights ?? emptyInsights(tier, identity)) };
      cache.write(saved);
      onChange();
    };
    const notes = saved.notes ? null : runAgent(agent, agents[agent], notesRequest(pack), signal).then((response) => {
      if (!response || signal.aborted) return;
      const clean = groundInsights(response, pack, recap, identity);
      update({ notes: true }, ({ voices, corrections }) => ({ ...clean, voices, ...(corrections && { corrections }) }));
    }).catch(() => {});
    const asking = Object.keys(scope);
    const answered = asking.length > 0 && asking.every((name) => saved.sampledAgents?.includes(name));
    const judged = answered ? null : data.sampleFor(asking).then(async (sample) => {
      if (signal.aborted) return;
      const requests = authorshipRequests(sample, scope);
      if (!requests.length) return;
      const { voices, corrections, complete } = await refineVoices(requests, scope, signal);
      if (!voices && !corrections && !complete) return;
      update(complete ? { sampledAgents: asking } : {}, ({ corrections: kept, ...insights }) => complete
        ? { ...insights, voices, ...(corrections && { corrections }) }
        : { ...insights, voices: voices ?? insights.voices, ...((corrections ?? kept) && { corrections: corrections ?? kept }) });
    }).catch(() => {});
    work = Promise.all([notes, judged]).then(() => {
      clearTimeout(deadline);
      if (!isCurrent()) return;
      settled = true;
      onChange();
    });
  }

  return {
    sampleAgents: () => enabled() ? pref.agents : [],
    attach(recap, sample, outDir, sampleFor = async () => sample) {
      const identity = identifyRecap(recap);
      data = { recap, sampleFor, identity };
      loadCache();
      if (options.insights) {
        let raw;
        try { raw = JSON.parse(readFileSync(options.insights, "utf8")); }
        catch { throw new Error("could not read --insights as JSON"); }
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("--insights needs a JSON object");
        if (raw.recap?.hash === identity.hash) {
          saved = { notes: true, insights: groundInsights(raw, buildFactsPack(recap, 0, callerAgent), recap, identity) };
        } else say("  The notes in --insights are for a different recap. The story will use the local numbers.");
      }
      resolveScan(data);
      if (!options.factsOut) return [];
      const paths = [join(outDir, "facts.json"), join(outDir, "insights-schema.json")];
      for (const [i, value] of [{ ...buildFactsPack(recap, 0, callerAgent), recap: identity }, CALLER_NOTES_SCHEMA].entries()) {
        writeFileSync(paths[i], JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
      }
      return paths;
    },
    recapIdentity: () => data?.identity,
    slot() {
      if (saved.insights) return { state: "ready", data: saved.insights };
      return { state: enabled() && !settled ? "pending" : "none" };
    },
    skipOffer() { offer.abort(); },
    discard() {
      abandoned = true;
      settled = true;
      offer.abort();
      checking.abort();
      activeRun?.abort();
      resolveScan(null);
      if (data) onChange();
    },
    canChange: () => !caller && (pref?.agent === "off" || Object.keys(agents).length > 0),
    async change() {
      if (pref?.agent === "off" && !Object.keys(agents).length) agents = await availableAgents(checking.signal);
      if (!Object.keys(agents).length) return;
      offer.abort();
      const name = await pickAgent(agents, enabled() ? pref.agent : null, interrupt, checking.signal);
      if (!name || abandoned) return;
      const choice = name === "off" ? { agent: "off", agents: [], tier: 0 } : await askAgent(name, agents, scanned, interrupt, checking.signal);
      if (!choice) return;
      choose(choice);
      if (enabled()) start();
      else say("  Smarter mode is off.");
    },
    async done() {
      await initial;
      await work;
    },
  };
}
