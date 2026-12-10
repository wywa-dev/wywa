import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readSettings, saveSetting, settingsFile } from "../settings.js";
import { interactive, say } from "../term.js";
import { identifyRecap, insightsCache } from "./cache.js";
import { askAgent, pickAgent } from "./consent.js";
import { AGENT_SOURCE, buildFactsPack, dossierTexts, projectNames, scopedDossier } from "./facts-pack.js";
import { emptyInsights, groundInsights, groundPatterns } from "./grounding.js";
import { CALLER_NOTES_SCHEMA, notesRequest, patternsRequest } from "./notes.js";
import { AGENTS, availableAgents, runAgent, withheld } from "./runner.js";
import { authorshipRequests, refineVoices } from "./voices.js";

export const PI_ROUTES = ["direct", "family", "off"];
/** With no terminal, how long the command waits for the agents before it writes what it has. */
const UNATTENDED_MS = 90_000;

/** The summary's words for the sampled ranges the story shows, or null when it shows none. */
function rangesShown({ voices, corrections } = {}) {
  if (voices && corrections) return "ranges written";
  return voices || corrections ? `${voices ? "voices" : "corrections"} range written` : null;
}

export function smarterMode(options, home, onChange, interrupt, { hasPi = false } = {}) {
  const caller = options.factsOut || options.insights || options.json || process.env.CLAUDECODE || process.env.CODEX_THREAD_ID || process.env.T3CODE_THREAD_ID;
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
  let piRoute = PI_ROUTES.includes(settings.values?.piRoute) ? settings.values.piRoute : "direct";
  let data;
  let agents = {};
  let cache;
  let saved = {};
  let work = Promise.resolve();
  let activeRun;
  let settled = false;
  let abandoned = false;
  let askedFirst = false;
  // What the terminal's summary line says of this run: who was asked, whether anything was handed to them yet, which
  // parts (notes, ranges) were asked for and which are still to come, why no sampled range shows when none does, and
  // whether the mode already said it was turned off.
  let asked = [];
  let sent = false;
  let started = new Set();
  let waiting = new Set();
  let rangeStatus = null;
  let toldOff = false;
  let resolveScan;
  const scanned = new Promise((resolve) => { resolveScan = resolve; });
  const offer = new AbortController();
  const checking = new AbortController();
  const enabled = () => pref && AGENTS.includes(pref.agent);

  /** Says, on stderr as a withheld agent is, that the chosen writer is signed out and who writes in its place. */
  function tellAway(agent, writer) {
    process.stderr.write(`wywa: ${agent} is unavailable or signed out, so ${writer ? `${writer} writes the notes` : "the story uses the local numbers"}.\n`);
  }

  function warnSettings() {
    if (warned) return;
    warned = true;
    process.stderr.write("wywa: could not read or save the agent notes choice in settings.json.\n");
  }

  function save(key, value) {
    try { saveSetting(file, key, value); }
    catch { warnSettings(); }
  }

  function choose(value) {
    if (!value || abandoned) return;
    const { timedOut, ...clean } = value;
    pref = clean;
    if (!timedOut) save("agent", clean);
    if (data) {
      loadCache();
      onChange();
    }
  }

  if (!caller && settings.error) warnSettings();
  if (!caller && options.piRoute) {
    piRoute = options.piRoute;
    save("piRoute", piRoute);
  }
  // --agent picks who writes the notes. It keeps what the person already allowed that agent to read, and asks for no more.
  if (!caller && options.agent) choose({ agent: options.agent, agents: AGENTS.filter((agent) => agent === options.agent), tier: stored?.agent === options.agent && stored.tier === 1 ? 1 : 0 });
  let resolveOfferGate;
  const offerGate = options.hosts?.length
    ? new Promise((resolve) => { resolveOfferGate = resolve; })
    : Promise.resolve();
  let resolveOfferReady;
  const offerReady = new Promise((resolve) => { resolveOfferReady = resolve; });
  const discover = !caller && pref?.agent !== "off" && (interactive || enabled()) ? availableAgents(checking.signal) : Promise.resolve({});
  const offerDone = discover.then(async (signedIn) => {
    if (abandoned) {
      resolveOfferReady();
      return;
    }
    agents = signedIn;
    if (!pref && interactive && Object.keys(agents).length) {
      await offerGate;
      if (abandoned || offer.signal.aborted || pref) {
        resolveOfferReady();
        return;
      }
      askedFirst = true;
      const asking = askAgent(Object.keys(agents)[0], agents, scanned, interrupt, offer.signal, piRoute, choose, { hasPi });
      resolveOfferReady();
      await asking;
    } else {
      resolveOfferReady();
    }
  }).catch(() => { resolveOfferReady(); });
  const initial = offerDone.then(async () => {
    if (abandoned || !enabled()) return;
    if (await scanned) await start();
  }).catch(() => {});

  function loadCache(blocked = []) {
    activeRun?.abort();
    activeRun = null;
    settled = false;
    cache = enabled() ? insightsCache(home, data.identity, { ...pref, piRoute, blocked }) : null;
    saved = cache?.read() ?? {};
  }

  async function start() {
    if (abandoned) return;
    // A writer signed out is passed over as a withheld one is: another agent the person allowed writes in its place.
    asked = [];
    sent = false;
    started = new Set();
    waiting = new Set();
    rangeStatus = null;
    if (!pref.agents.concat(pref.agent).some((name) => agents[name]) || !(data.recap.totals?.prompts > 0 || data.recap.totals?.sessions > 0)) {
      if (!agents[pref.agent]) tellAway(pref.agent, null);
      settled = true;
      onChange();
      return;
    }
    const { agent, tier } = pref;
    const { recap, identity } = data;
    const scope = Object.fromEntries(pref.agents.filter((name) => agents[name]).map((name) => [name, agents[name]]));
    const asking = Object.keys(scope);
    // History goes only to an agent whose service wywa can verify; the terminal says which was withheld and why.
    const blocked = (await Promise.all([...new Set([...asking, agent])].map(async (name) => ((await withheld(name)).length ? name : null)))).filter(Boolean);
    if (abandoned || pref.agent !== agent) return;
    // The cache keeps apart what each writer wrote: a writer passed over, withheld or signed out, is part of its key.
    loadCache(agents[agent] ? blocked : [...new Set([...blocked, agent])]);
    const controller = new AbortController();
    activeRun = controller;
    const signal = controller.signal;
    const open = asking.filter((name) => !blocked.includes(name));
    asked = open;
    // A withheld agent is sent nothing, and a signed-out one can be sent nothing. Another agent the person allowed writes
    // the notes in its place, or the rules' stay.
    const writer = blocked.includes(agent) || !agents[agent] ? open[0] : agent;
    if (!agents[agent]) tellAway(agent, writer);
    const base = writer ? buildFactsPack(recap, tier, writer) : null;
    const deadline = !interactive ? setTimeout(() => controller.abort(), UNATTENDED_MS) : null;
    const isCurrent = () => !abandoned && activeRun === controller;
    const send = (...request) => {
      if (isCurrent()) sent = true;
      return runAgent(...request);
    };
    const update = (patch, merge) => {
      if (!isCurrent()) return;
      saved = { ...saved, ...patch, insights: merge(saved.insights ?? emptyInsights(tier, identity, base?.threadId)) };
      cache.write(saved);
      onChange();
    };
    const done = (list, name) => Array.isArray(list) && list.includes(name);
    const cached = saved.notes && open.every((name) => done(saved.patterned, name) && done(saved.sampledAgents, name));
    const evidence = cached || !open.length ? Promise.resolve({ sample: [], dossiers: {} }) : data.evidenceFor(open).catch(() => ({ sample: [], dossiers: {} }));
    const names = projectNames(recap);

    // Stage 1, once for each verified agent: its own dossier, read by the agent that already received those sessions.
    // What it finds goes to the Detail View under its name, and to no other agent.
    const read = Object.fromEntries(open.map((name) => [name, done(saved.patterned, name)
      ? Promise.resolve((saved.insights?.patterns ?? []).filter((p) => p.route === name))
      : evidence.then(async ({ dossiers }) => {
        const dossier = scopedDossier(dossiers?.[name], tier);
        if (!dossier || signal.aborted) return [];
        const response = await send(name, scope[name], patternsRequest(dossier), signal);
        if (!response || signal.aborted) return null;
        const own = (recap.projects ?? []).filter((p) => (p.sources ?? []).includes(AGENT_SOURCE[name])).map((p) => p.label);
        const found = groundPatterns(response, dossier, recap, { route: name, tier, withheld: tier === 1 ? names.filter((label) => !own.includes(label)) : names });
        update({ patterned: [...new Set([...(saved.patterned ?? []), name])] }, (insights) => ({ ...insights, patterns: [...(insights.patterns ?? []).filter((p) => p.route !== name), ...found] }));
        return found;
      }).catch(() => null)]));

    // Stage 2, for the agent that writes the notes: the year's facts, the thread, and its own patterns. Its request is
    // queued before any voice batch, so sampling never holds the notes back.
    const notesQueued = saved.notes || !writer ? null : Promise.all([read[writer], evidence]).then(([own, { dossiers }]) => {
      if (signal.aborted) return null;
      const patterns = (own ?? []).map(({ kind, title, body }) => ({ kind, title, body }));
      const dossier = dossiers?.[writer] ?? null;
      const pack = buildFactsPack(recap, tier, writer, dossier);
      return { pack, dossier, response: send(writer, agents[writer], notesRequest(pack, patterns), signal) };
    }).catch(() => null);
    const notes = notesQueued?.then(async (queued) => {
      if (!queued) return;
      const { pack, dossier, response } = queued;
      const raw = await response;
      if (!raw || signal.aborted) return;
      const shown = dossierTexts(dossier);
      const clean = groundInsights(raw, pack, recap, identity, { echo: shown });
      update({ notes: true }, ({ voices, corrections, patterns: kept }) => ({ ...clean, patterns: kept ?? [], voices, ...(corrections && { corrections }) }));
    }).catch(() => {}).finally(() => {
      if (isCurrent()) waiting.delete("notes");
    });
    if (notes) for (const set of [started, waiting]) set.add("notes");
    const sampling = Object.fromEntries(open.map((name) => [name, scope[name]]));
    const answered = open.length > 0 && open.every((name) => saved.sampledAgents?.includes(name));
    if (answered) rangeStatus = "too wide to show";
    const judged = answered || !open.length ? null : Promise.all([evidence, notesQueued]).then(async ([{ sample }]) => {
      if (signal.aborted) return;
      const requests = authorshipRequests(sample, sampling);
      if (!requests.length) return void (rangeStatus = "not sampled");
      if (isCurrent()) sent = true;
      const { voices, corrections, complete } = await refineVoices(requests, sampling, signal);
      if (complete && isCurrent()) rangeStatus = "too wide to show";
      if (!voices && !corrections && !complete) return;
      update(complete ? { sampledAgents: open } : {}, ({ corrections: kept, ...insights }) => complete
        ? { ...insights, voices, ...(corrections && { corrections }) }
        : { ...insights, voices: voices ?? insights.voices, ...((corrections ?? kept) && { corrections: corrections ?? kept }) });
    }).catch(() => {}).finally(() => {
      if (isCurrent() && signal.aborted && !rangeStatus) rangeStatus = "timed out";
      if (isCurrent()) waiting.delete("ranges");
    });
    if (judged) for (const set of [started, waiting]) set.add("ranges");
    work = Promise.all([notes, judged, ...Object.values(read)]).then(() => {
      clearTimeout(deadline);
      if (!isCurrent()) return;
      settled = true;
      onChange();
    });
    await work;
  }

  /** The summary's words for a run the person quit: what the story keeps, and what was never sent or never came back. */
  function quitLine() {
    const patterns = saved.insights?.patterns;
    const shown = rangesShown(saved.insights);
    const over = (part) => sent && started.has(part) && !waiting.has(part);
    const kept = [
      saved.notes ? "notes written" : over("notes") ? "notes failed" : null,
      shown ?? (over("ranges") ? `ranges ${rangeStatus ?? "failed"}` : null),
      !saved.notes && patterns?.length ? "patterns written" : null,
    ].filter(Boolean);
    const local = "so the story uses the local numbers";
    if (!sent) return kept.length ? `${kept.join(", ")}, quit before anything else was sent` : `quit before anything was sent, ${local}`;
    if (!kept.length) return `quit before an answer came back, ${local}`;
    const left = [waiting.has("notes") && "the notes", waiting.has("ranges") && (shown ? "the rest of the sample" : "the ranges")].filter(Boolean);
    return `${kept.join(", ")}, quit before ${left.length ? left.join(" and ") : "the rest"} came back`;
  }

  return {
    piRoute: () => piRoute,
    attach(recap, evidence, outDir, evidenceFor = async () => evidence) {
      const identity = identifyRecap(recap);
      data = { recap, evidenceFor, identity };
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
    /**
     * The terminal's line on the smarter mode, `final` once its agents are done, or null when it was never offered, an
     * agent runs wywa, or the person just turned it off with `a`. It says what the story shows, from the saved insights.
     * `quitting` says what the person left: whether anything was sent, what the story keeps, and what never came back.
     */
    summary(quitting = false) {
      if (caller || !pref || abandoned) return null;
      if (!enabled()) return toldOff || askedFirst ? null : { final: true, text: "off" };
      const displayName = (id) => ({ claude: "Claude Code", codex: "Codex" }[id] ?? id);
      const who = `on with ${(asked.length ? asked : [pref.agent]).map(displayName).join(" and ")}`;
      const line = (text) => ({ final: settled, text: `${who}: ${text}` });
      if (!settled) return line(quitting ? quitLine() : "writing the notes and ranges");
      if (!asked.length && !sent) return line("sent nothing, so the story uses the local numbers");
      const { voices, corrections, patterns } = saved.insights ?? {};
      const timedOut = rangeStatus === "timed out";
      if (!saved.notes && !voices && !corrections && !patterns?.length && !timedOut) return line("failed, so the story uses the local numbers");
      if (saved.notes && voices && corrections && !timedOut) return line("notes and ranges written");
      // A range never asked for, as when no agent may read history, is not said to have failed.
      const ranges = rangesShown(saved.insights) ?? (started.has("ranges") || rangeStatus ? `ranges ${rangeStatus ?? "failed"}` : null);
      const timeout = timedOut && (voices || corrections) ? "sampling timed out" : null;
      const kept = !saved.notes && patterns?.length ? "patterns written" : null;
      return line([`notes ${saved.notes ? "written" : "failed"}`, ranges, timeout, kept].filter(Boolean).join(", "));
    },
    slot() {
      if (saved.insights) return { state: "ready", data: saved.insights };
      return { state: enabled() && !settled ? "pending" : "none" };
    },
    /** True while agent notes are on for this run: chosen now or saved, and not dropped. */
    isOn: () => !abandoned && Boolean(enabled()),
    offerReady,
    offerDone,
    askedFirstQuestion: () => askedFirst,
    allowOffer() { resolveOfferGate?.(); },
    skipOffer() {
      resolveOfferGate?.();
      offer.abort();
    },
    discard() {
      abandoned = true;
      settled = true;
      resolveOfferGate?.();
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
      const choice = name === "off" ? { agent: "off", agents: [], tier: 0 } : await askAgent(name, agents, scanned, interrupt, checking.signal, piRoute, null, { hasPi, isChange: true });
      if (!choice) return;
      toldOff = !AGENTS.includes(choice.agent);
      choose(choice);
      if (enabled()) start();
      else if (name === "off") say("  Agent notes are off.");
    },
    async done() {
      await initial;
      await work;
    },
  };
}
