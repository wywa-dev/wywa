#!/usr/bin/env node
// The command on a machine whose renderer cannot make the clip: the clone's cli/scripts/measure/no-clip.sh,
// with its files in this run's folders, on this run's synthetic home.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EXIT, PLATFORM, Refusal, appEnv, captureDir, checker, envGuard, homeGuard, loadRun } from "./lib.mjs";

const HELP = `drive-noclip.mjs --run ID [--before]

Runs the clone's cli/scripts/measure/no-clip.sh on the run's synthetic home with
--only-dirs --claude-dir <home>/.claude and TMPDIR in the run folder. Its stand-in renderer exits 4 for clip
with a reason and runs the real one for everything else; without a terminal the story and the cards are made
and the page is told there is no clip; in a pseudo-terminal (keys.py) the keys offer the cards and no link.
Passes when no-clip.sh passes every one of its checks and leaves no file behind in the run's temporary folder
or the home. --before runs it with WYWO_NOCLIP_CONTROL=1, so the real renderer makes the clip and its checks
must fail. Captures: <run>/captures/noclip/. Exit 0 when every check passed, 1 when one failed, 2 bad usage,
3 a guard refused.`;

const LEFT = (dir, prefix) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.startsWith(prefix)) : []);

function main(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--run") o.run = argv[++i];
    else if (argv[i] === "--before") o.before = true;
    else if (argv[i] === "-h" || argv[i] === "--help") return console.log(HELP), EXIT.ok;
    else throw new Refusal(`unknown option ${argv[i]}\n\n${HELP}`, EXIT.usage);
  }
  const run = loadRun(o.run);
  const { paths, meta } = run;
  envGuard(paths);
  homeGuard(paths);
  const script = join(paths.src, "cli", "scripts", "measure", "no-clip.sh");
  if (!existsSync(script)) throw new Refusal(`the clone has no ${script}`, EXIT.prereq);
  const cap = captureDir(run, o.before ? "noclip-before" : "noclip", "no-clip.sh with a renderer that exits 4 for clip");
  const c = checker("noclip: ");
  const cmd = ["sh", script, paths.home, "--only-dirs", "--claude-dir", join(paths.home, ".claude")];
  const r = spawnSync(cmd[0], cmd.slice(1), { env: appEnv(paths, o.before ? { WYWO_NOCLIP_CONTROL: "1" } : {}), encoding: "utf8", timeout: 600_000 });
  writeFileSync(join(cap, "no-clip.txt"), `$ ${cmd.join(" ")}\n--- stdout\n${r.stdout}--- stderr\n${r.stderr}--- exit ${r.status ?? r.signal}\n`);
  const lines = `${r.stdout}`.split("\n");
  const pass = lines.filter((l) => l.startsWith("PASS "));
  const fail = lines.filter((l) => l.startsWith("FAIL "));
  for (const l of fail) console.log(`  ${l}`);
  c.check("no-clip.sh passes every check: the story and cards without a clip, the reason, the page told, the keys offering the cards and no link", r.status === 0 && fail.length === 0 && pass.length >= 20, `exit ${r.status ?? r.signal}, ${pass.length} PASS, ${fail.length} FAIL`);
  if (o.before) return c.done();
  c.check("it read only the synthetic home", lines.some((l) => /^PASS read only the synthetic home: \d+ files read/.test(l)), lines.find((l) => /read only the synthetic home/.test(l)) ?? "no read line");
  const leftTmp = LEFT(paths.tmp, "wywo-noclip.");
  const leftOut = LEFT(join(paths.home, "out"), "noclip-");
  c.check("its files stayed in this run's folders and are gone", leftTmp.length === 0 && leftOut.length === 0 && !/kept \//.test(r.stdout), `${leftTmp.length} in ${paths.tmp}, ${leftOut.length} in the home's out/`);
  console.log(`noclip: ${meta.rev.slice(0, 10)} ${PLATFORM}; captures in ${cap}`);
  return c.done();
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`drive-noclip: ${e.message}`);
  process.exitCode = e instanceof Refusal ? e.code : EXIT.failed;
}
