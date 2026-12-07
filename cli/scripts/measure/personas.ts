// Synthetic agent homes for people who work in ways a reader could tell apart: what `gen-history.ts --persona`
// writes. Each is a year of Claude Code transcripts (and, for one, Codex rollouts) made from a day plan, so the
// engine measures the habit instead of being handed it. Names and traits are fixtures/personas.ts's.
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MIN = 60_000;
const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 5);
const END = Date.UTC(2026, 10, 21);
const MODEL = "claude-opus-5-5";
const ASKS = ["make the header sticky", "fix the failing test", "why is this slow", "rename the module", "add a retry here", "tidy the config loader", "write the migration", "check the cache keys", "split this function", "update the fixtures"];
const TOOLS: [string, Record<string, string>][] = [["Bash", { command: "bun test" }], ["Edit", { file_path: "src/main.ts" }], ["Read", { file_path: "src/main.ts" }], ["Grep", { pattern: "TODO" }]];

type Line = Record<string, unknown>;
interface Home {
  /** Claude Code transcripts by path under the home, each a list of records. */
  files: Map<string, Line[]>;
  history: Line[];
  /** Codex rollouts by path under the home. */
  rollouts: Map<string, Line[]>;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A person's working days and the sessions each holds, written as their agent's own records. */
class Year {
  home: Home = { files: new Map(), history: [], rollouts: new Map() };
  private n = 0;
  private uid = 0;
  constructor(readonly rand: () => number, readonly canary: string) {}

  days(from = START, to = END): number[] {
    const out: number[] = [];
    for (let t = from; t <= to; t += DAY) if (![0, 6].includes(new Date(t).getUTCDay()) && this.rand() > 0.12) out.push(t);
    return out;
  }

  /** A prompt carrying a canary that names where it was typed: `c` for Claude Code, `x` for Codex. */
  ask(route: "c" | "x"): string {
    return `${ASKS[Math.floor(this.rand() * ASKS.length)]} ${this.canary}-${route}${++this.uid}`;
  }

  /** Opens a Claude Code session in `project`; `keep` false leaves only its prompt history, as after 30 days. */
  claude(project: string, keep = true) {
    const sid = `${String(++this.n).padStart(8, "0")}-0000-4000-8000-${String(this.n).padStart(12, "0")}`;
    const cwd = `/Users/someone/code/${project}`;
    const path = `claude/projects/-Users-synthetic-code-${project}/${sid}.jsonl`;
    const base = { parentUuid: null, isSidechain: false, userType: "external", cwd, sessionId: sid, version: "2.1.0", gitBranch: "main", entrypoint: "cli" };
    const lines: Line[] = [];
    if (keep) this.home.files.set(path, lines);
    const stamp = (t: number) => new Date(t).toISOString();
    const session = {
      sid,
      prompt: (t: number, text = this.ask("c")) => {
        lines.push({ ...base, type: "user", message: { role: "user", content: text }, uuid: `u${++this.uid}`, timestamp: stamp(t) });
        this.home.history.push({ display: text, pastedContents: {}, project: cwd, sessionId: sid, timestamp: t });
      },
      /** Agent records from `from` for `minutes`, one at least every `every` minutes. */
      work: (from: number, minutes: number, every = 2.5) => {
        for (let m = 0.3; m <= minutes; m += every * (0.7 + 0.6 * this.rand())) {
          const [name, input] = TOOLS[Math.floor(this.rand() * TOOLS.length)];
          const id = ++this.uid;
          lines.push({ ...base, type: "assistant", requestId: `req_${id}`, uuid: `a${id}`, timestamp: stamp(from + m * MIN), message: { model: MODEL, id: `msg_${id}`, type: "message", role: "assistant", content: [{ type: "tool_use", id: `toolu_${id}`, name, input }], stop_reason: null, usage: { input_tokens: 5, cache_creation_input_tokens: 40, cache_read_input_tokens: 900, output_tokens: 120 } } });
        }
        lines.push({ ...base, type: "assistant", requestId: `req_e${++this.uid}`, uuid: `a${this.uid}`, timestamp: stamp(from + minutes * MIN), message: { model: MODEL, id: `msg_e${this.uid}`, type: "message", role: "assistant", content: [{ type: "text", text: "Done." }], usage: { input_tokens: 3, output_tokens: 8 } } });
      },
      stop: (t: number) => lines.push({ ...base, type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] }, uuid: `u${++this.uid}`, timestamp: stamp(t) }),
      /** A subagent of this session working from `from` for `minutes`. */
      subagent: (from: number, minutes: number) => {
        const sub: Line[] = [];
        this.home.files.set(`claude/projects/-Users-synthetic-code-${project}/${sid}/subagents/agent-${++this.uid}.jsonl`, sub);
        const side = { ...base, isSidechain: true, agentId: `a${this.uid}` };
        sub.push({ ...side, type: "user", message: { role: "user", content: "Look around the repository and report the layout of src" }, uuid: `s${++this.uid}`, timestamp: stamp(from) });
        for (let m = 0.5; m <= minutes; m += 2) sub.push({ ...side, type: "assistant", uuid: `a${++this.uid}`, timestamp: stamp(from + m * MIN), message: { model: MODEL, id: `msg_${this.uid}`, type: "message", role: "assistant", content: [{ type: "tool_use", id: `toolu_${this.uid}`, name: "Read", input: { file_path: "src/main.ts" } }], usage: { input_tokens: 4, output_tokens: 15 } } });
      },
    };
    return session;
  }

  /** A Codex rollout in `project`: prompts and the work after each. */
  codex(project: string, at: number) {
    const sid = `c${String(++this.n).padStart(7, "0")}-0000-4000-8000-${String(this.n).padStart(12, "0")}`;
    const cwd = `/Users/someone/code/${project}`;
    const d = new Date(at);
    const lines: Line[] = [];
    const stamp = (t: number) => new Date(t).toISOString();
    this.home.rollouts.set(`codex/sessions/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}/rollout-${stamp(at).slice(0, 19).replace(/:/g, "-")}-${sid}.jsonl`, lines);
    lines.push({ timestamp: stamp(at), type: "session_meta", payload: { session_id: sid, id: sid, timestamp: stamp(at), cwd, originator: "codex_cli_rs", cli_version: "0.99.0", source: "cli", model_provider: "openai" } });
    lines.push({ timestamp: stamp(at), type: "turn_context", payload: { turn_id: "t1", cwd, model: "gpt-6.1-codex", effort: "high" } });
    return {
      sid,
      prompt: (t: number, text = this.ask("x")) => lines.push({ timestamp: stamp(t), type: "event_msg", payload: { type: "user_message", message: text } }),
      work: (from: number, minutes: number, every = 2.5) => {
        for (let m = 0.3; m <= minutes; m += every * (0.7 + 0.6 * this.rand())) lines.push({ timestamp: stamp(from + m * MIN), type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: "bun test" }), call_id: `call_${++this.uid}` } });
        lines.push({ timestamp: stamp(from + minutes * MIN), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 10, output_tokens: 20 } } } });
      },
    };
  }
}

/** Prompts `gap` minutes apart from `from`, the agent working after each until the next: the person never away for long. */
function attended(s: ReturnType<Year["claude"]>, from: number, prompts: number, gap: number): number {
  for (let k = 0; k < prompts; k++) {
    s.prompt(from + k * gap * MIN);
    s.work(from + k * gap * MIN, gap - 0.4, Math.min(2.5, gap / 2));
  }
  return from + prompts * gap * MIN;
}

const at = (day: number, hour: number, minute = 0) => day + (hour * 60 + minute) * MIN;
const PROJECTS = ["harbor", "quartz", "ember", "atlas"];
const bigDay = (days: number[]) => days[Math.floor(days.length * 0.7)];

/** `n` sessions at once from 10:00, 15 prompts each, staggered so the person is always with one of them. */
function sideBySide(y: Year, day: number, n: number) {
  for (let k = 0; k < n; k++) attended(y.claude(PROJECTS[k % PROJECTS.length]), at(day, 10, k * 0.75), 15, 6);
}

/** How each persona's days go. Twins are planned to the same prompts and about the same hours of work. */
const PLANS: Record<string, (y: Year) => void> = {
  // 16 prompts five minutes apart by day, then one job handed over at 23:30 and left for two and a half hours.
  "night-leash": (y) => {
    for (const day of y.days()) {
      attended(y.claude("harbor"), at(day, 10), 16, 5);
      const night = y.claude("harbor");
      night.prompt(at(day, 23, 30));
      night.work(at(day, 23, 30), 150);
    }
  },
  // The same 17 prompts a day, each followed by about fourteen minutes of work: away, but never for long.
  "day-relay": (y) => {
    for (const day of y.days()) {
      attended(y.claude("harbor"), at(day, 9, 30), 9, 14);
      attended(y.claude("harbor"), at(day, 14), 8, 14);
    }
  },
  // Four sessions side by side every day, prompts staggered so the person is always with one of them.
  "steady-fleet": (y) => {
    const days = y.days();
    for (const day of days) sideBySide(y, day, day === bigDay(days) ? 8 : 4);
  },
  // The same 60 prompts a day in one session, and the same one day of the year with eight side by side.
  "one-big-day": (y) => {
    const days = y.days();
    for (const day of days) {
      if (day === bigDay(days)) sideBySide(y, day, 8);
      else attended(y.claude("harbor"), at(day, 10), 60, 1.5);
    }
  },
  // A run stopped about every fourth prompt, a few minutes in, and redirected at once.
  hawk: (y) => {
    for (const day of y.days()) {
      const s = y.claude("harbor");
      let t = at(day, 10);
      for (let k = 0; k < 28; k++) {
        s.prompt(t);
        if (k % 4 === 1) {
          const into = 3 + Math.floor(y.rand() * 4);
          s.work(t, into - 0.2, 1.5);
          s.stop(t + into * MIN);
          t += into * MIN + 20_000;
        } else {
          s.work(t, 5.5);
          t += 6 * MIN;
        }
      }
    }
  },
  // Each morning one prompt; the session it opens briefs three more, and each of those runs a subagent.
  dispatcher: (y) => {
    for (const day of y.days()) {
      const lead = y.claude("harbor");
      attended(lead, at(day, 10), 6, 6);
      for (let k = 0; k < 3; k++) {
        const child = y.claude("harbor");
        const from = at(day, 10, 8 + k * 9);
        child.prompt(from, `Act as the review sub-agent for this change. Check every public function and report back. ${y.canary}-c${k}`);
        child.work(from, 24);
        child.subagent(from + 2 * MIN, 12);
      }
    }
  },
  // A year of prompts in two projects, one after the other; transcripts for the last 30 days only.
  "claude-30": (y) => {
    const days = y.days();
    const kept = END - 29 * DAY;
    for (const day of days) {
      const project = day < START + (END - START) * 0.55 ? "harbor" : "quartz";
      const s = y.claude(project, day >= kept);
      attended(s, at(day, 10), 9, 5);
      s.prompt(at(day, 15));
      s.work(at(day, 15), 25);
    }
  },
  // Two sibling agent workspaces of one app, kept apart by the engine but one project to the person: one worked with
  // Claude Code, the other with Codex, a few prompts a day each.
  siblings: (y) => {
    const [mine, theirs] = ["WorkspaceApp/Agents/agent-11111111-2222-3333-4444-555555555555", "WorkspaceApp/Agents/agent-66666666-7777-8888-9999-000000000000"];
    for (const day of y.days()) {
      attended(y.claude(mine), at(day, 10), 8, 5);
      const c = y.codex(theirs, at(day, 15));
      for (let p = 0; p < 8; p++) {
        c.prompt(at(day, 15, p * 5));
        c.work(at(day, 15, p * 5), 4.6, 1.2);
      }
    }
  },
  // Codex all year, more of it at once each quarter and always attended; Claude Code's transcripts for 30 days.
  "more-hands": (y) => {
    const days = y.days();
    const kept = END - 29 * DAY;
    for (const day of days) {
      const side = 1 + Math.floor(((day - START) / (END - START)) * 3.99);
      for (let k = 0; k < side; k++) {
        const c = y.codex(PROJECTS[k], at(day, 10, k));
        for (let p = 0; p < 24; p++) {
          c.prompt(at(day, 10, k + p * 4));
          c.work(at(day, 10, k + p * 4), 3.6, 1.2);
        }
      }
      attended(y.claude("harbor", day >= kept), at(day, 14), 10, 4);
    }
  },
};

export const PERSONA_NAMES = Object.keys(PLANS);

/** Writes `name`'s year under `out` as `claude/` and `codex/` homes, and returns what it wrote. */
export function writePersona(out: string, name: string, seed: number): { files: number; bytes: number; prompts: number; canary: string } {
  const plan = PLANS[name];
  if (!plan) throw new Error(`no persona ${name}; one of ${PERSONA_NAMES.join(", ")}`);
  const canary = `CANARY-${name.toUpperCase()}-${seed}`;
  const year = new Year(rng(seed), canary);
  plan(year);
  rmSync(out, { recursive: true, force: true });
  let [files, bytes] = [0, 0];
  const put = (path: string, lines: Line[]) => {
    if (!lines.length) return;
    const file = join(out, path);
    mkdirSync(dirname(file), { recursive: true });
    const body = lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
    writeFileSync(file, body);
    const last = new Date(String((lines[lines.length - 1] as { timestamp?: unknown }).timestamp ?? END));
    if (Number.isFinite(last.getTime())) utimesSync(file, last, last);
    files++;
    bytes += body.length;
  };
  for (const [path, lines] of year.home.files) put(path, lines);
  for (const [path, lines] of year.home.rollouts) put(path, lines);
  put("claude/history.jsonl", year.home.history);
  writeFileSync(join(out, "claude", "settings.json"), JSON.stringify({ cleanupPeriodDays: name === "claude-30" || name === "more-hands" ? 30 : 365 }) + "\n");
  return { files, bytes, prompts: year.home.history.length + [...year.home.rollouts.values()].reduce((a, l) => a + l.filter((x) => (x.payload as { type?: string })?.type === "user_message").length, 0), canary };
}
