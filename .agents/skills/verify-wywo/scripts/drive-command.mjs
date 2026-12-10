#!/usr/bin/env node
// The command as an agent or a script runs it: stdout a pipe, stdin empty. From the checkout's
// cli/bin/wywo.js and from the built tarball through npx under the kill-on-network sandbox.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EXIT, PLATFORM, Refusal, appEnv, captureDir, checker, envGuard, loadRun, needTools, outDir } from "./lib.mjs";

const HELP = `drive-command.mjs --run ID [--only nontty,numbers,link-refused,offline,sources,codex-dir,pi-dir,recap,from,to] [--before]

Runs wywa with stdout a pipe and stdin empty on the run's synthetic home, each sub-feature in a fresh
output folder, and checks what it printed and wrote. offline runs the built tarball through
npx --offline inside sandbox-exec with a profile that kills any process on its first network use,
after a canary proves the profile kills. sources runs with no --only-dirs, so wywa finds the home's
five homes itself (Claude Code twice, Codex, Pi, T3 Code's database); pi-dir, codex-dir, recap, from and to each
add their flag to the usual --only-dirs --claude-dir <home>/.claude run. --before runs nontty's final
checks on a fresh output folder before the command runs, and each flag's final check on the same
command without its flag, where they must fail.
Captures: <run>/captures/command/. Exit 0 when every check passed, 1 when one failed, 2 bad usage,
3 a guard refused, 4 a prerequisite (sandbox-exec, nc) is missing.`;

const KILL = "(version 1)(allow default)(deny network* (with send-signal SIGKILL))";

function args(argv) {
  const o = { only: ["nontty", "numbers", "link-refused", "offline", ...FLAGS.map((f) => f.name)] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--run") o.run = argv[++i];
    else if (argv[i] === "--only") o.only = String(argv[++i] ?? "").split(",");
    else if (argv[i] === "--before") o.before = true;
    else if (argv[i] === "-h" || argv[i] === "--help") o.help = true;
    else throw new Refusal(`unknown option ${argv[i]}\n\n${HELP}`, EXIT.usage);
  }
  return o;
}

/**
 * The flags a person can pass, one drive each. `args` adds the flag to the usual read of the generated Claude home
 * (`base`), `homes` names the homes the scan may read (`notBefore`: and from when, as the engine skips session files
 * older than --from), and `check` is the final check, which fails on `base` alone.
 */
const FLAGS = [
  {
    name: "sources",
    what: "with no --only-dirs, wywa finds Claude Code (two homes), Codex, Pi and T3 Code by itself",
    args: () => [],
    base: (home) => ["--only-dirs", "--claude-dir", join(home, ".claude")],
    homes: ["claude", "claude-golden", "codex", "pi", "t3"],
    check: (r) => {
      const s = Object.fromEntries((r.sources ?? []).map((x) => [x.id, x]));
      return { ok: s["claude-code"]?.homes === 2 && s.codex?.homes === 1 && s.codex.sessions > 0 && s.pi?.homes === 1 && s.pi.sessions > 0 && s.t3?.homes === 1 && s.t3.sessions > 0, detail: (r.sources ?? []).map((x) => `${x.id} ${x.homes} home(s) ${x.sessions} sessions`).join(", ") };
    },
  },
  {
    name: "codex-dir",
    what: "--codex-dir <home>/.codex adds Codex to the scan",
    args: (home) => ["--codex-dir", join(home, ".codex")],
    homes: ["claude", "codex"],
    check: (r) => {
      const ids = (r.sources ?? []).map((x) => x.id);
      const codex = (r.sources ?? []).find((x) => x.id === "codex");
      return { ok: codex?.homes === 1 && codex.sessions > 0 && !ids.includes("t3"), detail: ids.join(", ") };
    },
  },
  {
    name: "pi-dir",
    what: "--pi-dir reads a Pi home on its own",
    base: (home) => ["--only-dirs", "--claude-dir", join(home, ".claude")],
    args: (home) => ["--only-dirs", "--pi-dir", join(home, ".pi")],
    homes: ["pi"],
    check: (r) => ({ ok: r.sources?.length === 1 && r.sources[0].id === "pi" && r.totals?.subagentSessions > 0, detail: `${r.totals?.sessions} sessions, ${r.totals?.subagentSessions} subagents` }),
  },
  {
    name: "recap",
    what: "--recap FILE plays that recap, with no scan",
    args: (home, src) => ["--recap", join(src, "fixtures", "edge", "zero-alone.json")],
    homes: null,
    check: (r, out, src) => {
      const given = JSON.parse(readFileSync(join(src, "fixtures", "edge", "zero-alone.json"), "utf8"));
      return { ok: JSON.stringify(r) === JSON.stringify(given) && !existsSync(join(out, "recap.json")), detail: `page recap ${JSON.stringify(r).length} bytes, given ${JSON.stringify(given).length}; recap.json ${existsSync(join(out, "recap.json")) ? "written" : "not written"}` };
    },
  },
  {
    name: "from",
    what: `--from ${new Date().getFullYear()}-07-01 starts the period there`,
    args: () => ["--from", `${new Date().getFullYear()}-07-01`],
    homes: ["claude"],
    notBefore: () => new Date(`${new Date().getFullYear()}-07-01T00:00:00`).getTime(),
    check: (r) => {
      const from = `${new Date().getFullYear()}-07-01`;
      return { ok: r.period?.from === from && r.coverage?.promptsFrom >= from && r.totals?.prompts > 0, detail: `period ${r.period?.from} to ${r.period?.to}, prompts from ${r.coverage?.promptsFrom}, ${r.totals?.prompts} prompts` };
    },
  },
  {
    name: "to",
    what: `--to ${new Date().getFullYear()}-03-31 ends the period there`,
    args: () => ["--to", `${new Date().getFullYear()}-03-31`],
    homes: ["claude"],
    check: (r) => {
      const to = `${new Date().getFullYear()}-03-31`;
      return { ok: r.period?.to === to && r.period?.lastActivity <= to && r.totals?.prompts > 0, detail: `period ${r.period?.from} to ${r.period?.to}, last activity ${r.period?.lastActivity}, ${r.totals?.prompts} prompts` };
    },
  },
];

function transcript(cap, name, cmd, r) {
  const text = `$ ${cmd.join(" ")}\n--- stdout\n${r.stdout}--- stderr\n${r.stderr}--- exit ${r.status ?? r.signal}\n`;
  writeFileSync(join(cap, `${name}.txt`), text);
  return text;
}

const PROGRESS_LINE = /^(reading history…|read [\d,]+ sessions? in .+|making clip and cards…)$/;

/** The files an agent's run must leave and report in the 0.3.0 relay summary: the story, three cards and both clips. */
function assertFiles(c, out, stdout, calls, { opened = true } = {}) {
  const storyPath = join(out, "story.html");
  const folder = out.endsWith("/") ? out : `${out}/`;
  const hasRelay =
    stdout.startsWith("while you were away: done in ") &&
    stdout.includes(`Story   ${storyPath}`) &&
    stdout.includes(`Files   ${folder}`) &&
    stdout.includes("3 cards (PNG), 2 clips (MP4), recap.json (private)") &&
    stdout.includes("For the person you are helping:");
  c.check("stdout is the 0.3.0 relay summary with absolute paths and no personal numbers", hasRelay && !/ prompts · .* sessions/.test(stdout), stdout.trim().split("\n")[0] || "empty stdout");
  const names = existsSync(out) ? readdirSync(out) : [];
  const want = [/^story\.html$/, /-wide\.png$/, /-story\.png$/, /-feed\.png$/, /-\d{4}\.mp4$/, /-\d{4}-vertical\.mp4$/];
  const matched = want.map((w) => names.find((n) => w.test(n))).filter(Boolean);
  const allNonEmpty = matched.length === want.length && matched.every((n) => statSync(join(out, n)).size > 0);
  c.check("output folder holds the story, three cards and both clips (4:5 and vertical)", allNonEmpty, matched.join(", ") || "no files");
  const page = existsSync(storyPath) ? readFileSync(storyPath, "utf8") : "";
  const recap = /<script id="recap" type="application\/json">([^<]+)<\/script>/.exec(page)?.[1];
  c.check("story.html carries the recap inline", recap && JSON.parse(recap).schema === 1, recap ? `${recap.length} bytes` : "no recap slot filled");
  c.check("story.html was told the clip was made", page.includes('"clip":"made"'));
  if (opened) {
    const log = existsSync(calls) ? readFileSync(calls, "utf8") : "";
    c.check("the tab was opened through the open stand-in", log.split("\n").some((l) => l === `open [${storyPath}]`), log.trim().split("\n").length ? `${log.trim().split("\n").filter(Boolean).length} call(s)` : "no call");
  }
}

function assertJsonRun(c, out, stdout, calls) {
  let doc = null;
  try {
    doc = JSON.parse(stdout);
  } catch {}
  const storyPath = join(out, "story.html");
  const cards = doc?.files?.cards ?? [];
  const clips = doc?.files?.clips ?? [];
  const allExist =
    doc?.story?.path === storyPath &&
    existsSync(storyPath) &&
    cards.length === 3 &&
    clips.length === 2 &&
    [...cards, ...clips].every((f) => typeof f.path === "string" && f.path.startsWith(`${out}/`) && existsSync(f.path) && statSync(f.path).size > 0);
  c.check("json: emits one wywa.result/2 document with ok: true, numbers: null and no browser open", Boolean(doc && doc.schema === "wywa.result/2" && doc.ok === true && doc.numbers === null && doc.story?.opened === "none"), doc ? `schema=${doc.schema} ok=${doc.ok} opened=${doc.story?.opened}` : "invalid JSON");
  c.check("json: files.cards (3), files.clips (2), files.missing (0) and story.path all exist on disk", Boolean(allExist && Array.isArray(doc?.files?.missing) && doc.files.missing.length === 0), `cards=${cards.length} clips=${clips.length} missing=${doc?.files?.missing?.length ?? "?"}`);
  const log = existsSync(calls) ? readFileSync(calls, "utf8").trim() : "";
  c.check("json: never calls open without --open", log === "", log || "none");
}

function main(argv) {
  const o = args(argv);
  if (o.help) return console.log(HELP), EXIT.ok;
  const run = loadRun(o.run);
  const { paths, meta } = run;
  envGuard(paths);
  const cli = join(paths.src, "cli");
  const wywo = join(cli, "bin", "wywo.js");
  const cap = captureDir(run, o.before ? "command-before" : "command", "wywa with stdout a pipe and stdin empty");
  const home = ["--only-dirs", "--claude-dir", join(paths.home, ".claude")];
  const c = checker();

  const run1 = (name, cmd, extra = {}) => {
    const calls = join(paths.tmp, `calls-${name}`);
    rmSync(calls, { force: true });
    const r = spawnSync(cmd[0], cmd.slice(1), { cwd: paths.home, env: appEnv(paths, { WYWO_VERIFY_CALLS: calls, ...extra }), stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 300_000 });
    transcript(cap, name, cmd, r);
    return { r, calls };
  };

  for (const f of FLAGS.filter((x) => o.only.includes(x.name))) {
    const out = outDir(paths, `command-${f.name}`);
    const args = o.before ? (f.base ?? (() => home))(paths.home) : [...(f.base ? [] : home), ...f.args(paths.home, paths.src)];
    const { r } = run1(f.name, ["node", wywo, ...args, "--no-open", "--out-dir", out], { WYWA_NO_PROGRESS: "1" });
    c.check(`${f.name}: exit 0, nothing on stderr with WYWA_NO_PROGRESS=1`, r.status === 0 && r.stderr === "", `exit ${r.status ?? r.signal}${r.stderr ? `; ${r.stderr.trim().split("\n")[0]}` : ""}`);
    const page = existsSync(join(out, "story.html")) ? readFileSync(join(out, "story.html"), "utf8") : "";
    const inline = /<script id="recap" type="application\/json">([^<]+)<\/script>/.exec(page)?.[1];
    const recap = inline ? JSON.parse(inline) : {};
    const homes = o.before ? ["claude"] : f.homes;
    if (homes) c.read(f.name, paths, join(out, "recap.json"), homes, o.before ? undefined : f.notBefore?.());
    const v = f.check(recap, out, paths.src);
    c.check(`${f.name}: ${f.what}`, v.ok, v.detail);
  }

  if (o.before) {
    if (o.only.includes("nontty")) {
      const out = outDir(paths, "command-before");
      mkdirSync(out, { recursive: true });
      assertFiles(c, out, "", join(paths.tmp, "calls-before"));
    }
    return c.done();
  }

  if (o.only.includes("nontty")) {
    const out = outDir(paths, "command");
    const { r, calls } = run1("nontty", ["node", wywo, ...home, "--out-dir", out]);
    const errLines = r.stderr.split("\n").filter(Boolean);
    c.check("nontty: exit 0", r.status === 0, `exit ${r.status ?? r.signal}`);
    c.check("nontty: stderr has only terse progress lines", errLines.every((l) => PROGRESS_LINE.test(l)), errLines.join(" | ") || "empty");
    assertFiles(c, out, r.stdout, calls);
    c.read("nontty", paths, join(out, "recap.json"));

    const outJson = outDir(paths, "command-json");
    const j = run1("nontty-json", ["node", wywo, ...home, "--json", "--out-dir", outJson], { WYWA_NO_PROGRESS: "1" });
    c.check("json: exit 0, empty stderr with WYWA_NO_PROGRESS=1", j.r.status === 0 && j.r.stderr === "", `exit ${j.r.status ?? j.r.signal}${j.r.stderr ? `; ${j.r.stderr.trim().split("\n")[0]}` : ""}`);
    assertJsonRun(c, outJson, j.r.stdout, j.calls);
    c.read("nontty-json", paths, join(outJson, "recap.json"));
  }

  if (o.only.includes("numbers")) {
    const out = outDir(paths, "command-numbers");
    const { r } = run1("numbers", ["node", wywo, ...home, "--no-open", "--numbers", "--out-dir", out], { WYWA_NO_PROGRESS: "1" });
    const count = r.stdout.split("\n").find((l) => /^Numbers /.test(l) && / prompts · .* sessions · /.test(l));
    const postBlock = /^Post {4}([\s\S]*?)\n\nFor the person you are helping:/m.exec(r.stdout)?.[1] ?? "";
    const post = postBlock.split("\n").map((l, i) => (i === 0 ? l : l.replace(/^ {8}/, ""))).join("\n").trim();
    c.check("numbers: exit 0", r.status === 0, `exit ${r.status ?? r.signal}`);
    c.check("numbers: --numbers adds the one-line count", Boolean(count), count ?? "no count line");
    c.check("numbers: and the post, ending with npx wywa", post.endsWith("npx wywa") && post.includes("while you were away"), JSON.stringify(post));
    writeFileSync(join(cap, "post.txt"), post + "\n");
    c.read("numbers", paths, join(out, "recap.json"));
  }

  if (o.only.includes("link-refused")) {
    const out = outDir(paths, "command-link");
    const { r } = run1("link-refused", ["node", wywo, ...home, "--no-open", "--link", "--out-dir", out], {
      WYWO_LINK_ENDPOINT: "http://127.0.0.1:1",
    });
    c.check("link-refused: --link without a terminal exits 1", r.status === 1, `exit ${r.status ?? r.signal}`);
    c.check("link-refused: and says nothing was uploaded", /--link .*needs a terminal.*\. Nothing was uploaded\./.test(r.stderr), r.stderr.trim().split("\n").pop());
  }

  if (o.only.includes("offline")) {
    if (process.platform !== "darwin") throw new Refusal("the kill-profile sandbox is macOS's sandbox-exec; on Linux use cli/'s container check", EXIT.prereq);
    needTools(["sandbox-exec", "nc", "npx"]);
    const plain = spawnSync("nc", ["-z", "-w", "1", "127.0.0.1", "9"]);
    const boxed = spawnSync("sandbox-exec", ["-p", KILL, "nc", "-z", "-w", "1", "127.0.0.1", "9"]);
    c.check("offline: canary: nc to loopback is killed under the profile and not without it", boxed.signal === "SIGKILL" && plain.signal === null, `without: exit ${plain.status}; under the profile: ${boxed.signal ?? `exit ${boxed.status}`}`);
    const out = outDir(paths, "command-offline");
    const npmCache = join(paths.npm, "offline");
    rmSync(npmCache, { recursive: true, force: true });
    const cmd = ["sandbox-exec", "-p", KILL, "npx", "--yes", "--offline", `--package=${meta.tarball}`, "wywa", ...home, "--out-dir", out];
    const { r, calls } = run1("offline", cmd, { npm_config_cache: npmCache, WYWA_NO_PROGRESS: "1" });
    c.check("offline: npx from the tarball exits 0 under the kill profile, nothing killed", r.status === 0 && r.signal === null, `exit ${r.status ?? r.signal}`);
    c.check("offline: nothing on stderr with WYWA_NO_PROGRESS=1", r.stderr === "", r.stderr.trim().split("\n")[0]);
    assertFiles(c, out, r.stdout, calls);
    c.read("offline", paths, join(out, "recap.json"));
  }
  console.log(`command: ${meta.rev.slice(0, 10)} ${PLATFORM}; captures in ${cap}`);
  return c.done();
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`drive-command: ${e.message}`);
  process.exitCode = e instanceof Refusal ? e.code : EXIT.failed;
}
