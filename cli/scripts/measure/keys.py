#!/usr/bin/env python3
"""The terminal path, driven through a pseudo-terminal with stand-ins for open, osascript and xdg-open.

Runs `wywa` on a synthetic home, waits for the share files, presses c, f, x, b and q, and checks
what each key asked the system to do. Nothing reaches the real clipboard, browser or Finder.
With WYWO_EXPECT_NO_CLIP=1 the renderer cannot make a clip on this machine: the reason is printed, f shows
the cards, and no link is offered.
usage: keys.py <synthetic-home> -- <command...>
"""
import atexit, glob, json, os, pty, re, select, shutil, subprocess, sys, tempfile, time
from urllib.parse import unquote

home = sys.argv[1]
cmd = sys.argv[sys.argv.index("--") + 1:]
assert home.startswith("/tmp/"), "the home must be a synthetic one under /tmp"
endpoint = os.environ.get("WYWO_LINK_ENDPOINT", "off")
if endpoint != "off" and re.fullmatch(r"http://127\.0\.0\.1:[0-9]+", endpoint) is None:
    sys.exit("keys.py: WYWO_LINK_ENDPOINT must be off or a 127.0.0.1 stand-in")
if "--only-dirs" not in cmd and "--recap" not in cmd:
    cmd += ["--only-dirs", "--claude-dir", os.path.join(home, ".claude"),
            "--codex-dir", os.path.join(home, ".codex"), "--pi-dir", os.path.join(home, ".pi")]
shim = tempfile.mkdtemp(prefix="wywo-keys-")
atexit.register(lambda: shutil.rmtree(shim, ignore_errors=True))
calls = os.path.join(shim, "calls")
test_agent = os.environ.get("WYWO_TEST_AGENT") == "1"
for tool in ("open", "osascript", "xdg-open"):
    with open(os.path.join(shim, tool), "w") as f:
        f.write(f'#!/bin/sh\nprintf "%s" "{tool}" >> {calls}\nfor a in "$@"; do printf " [%s]" "$a" >> {calls}; done\necho >> {calls}\n')
    os.chmod(os.path.join(shim, tool), 0o755)
for tool in ("claude", "codex"):
    script = "#!/bin/sh\nexit 1\n"
    if test_agent and tool == "claude":
        script = """#!/bin/sh
if [ "$1" = auth ] && [ "$2" = status ]; then
  echo '{"loggedIn":true,"apiProvider":"firstParty"}'
else
  cat >/dev/null
  echo '{"structured_output":{"tagline":{"text":"You set the tempo.","personal":false}}}'
fi
"""
    with open(os.path.join(shim, tool), "w") as f:
        f.write(script)
    os.chmod(os.path.join(shim, tool), 0o755)
env = dict(os.environ, HOME=home, WYWO_TEST_HOME=home, PAGER="cat", PATH=f"{shim}:{os.environ['PATH']}", COLUMNS="160", LINES="40")
env.update(WYWO_LINK_ENDPOINT=endpoint, WYWO_LINK_TEST="1")
for var in ("CI", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "CLAUDECODE", "CODEX_THREAD_ID", "T3CODE_THREAD_ID", "XDG_CONFIG_HOME"):
    env.pop(var, None)

pid, fd = pty.fork()
if pid == 0:
    os.execvpe(cmd[0], cmd, env)

screen = b""
def read(seconds):
    global screen
    end = time.time() + seconds
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try:
                screen += os.read(fd, 65536)
            except OSError:
                return
def wait_for(pattern, seconds):
    end = time.time() + seconds
    while time.time() < end:
        read(0.2)
        if re.search(pattern, text()):
            return True
    return False
def text():
    return re.sub(rb"\x1b\[[0-9;?]*[A-Za-z]", b"", screen).decode("utf8", "replace")
def call_lines():
    return open(calls).read().splitlines() if os.path.exists(calls) else []
def processes():
    """Every live process as pid -> (ppid, pgid, command)."""
    rows = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,pgid=,stat=,command="], capture_output=True, text=True).stdout
    procs = {}
    for row in rows.splitlines():
        f = row.split(None, 4)
        if len(f) == 5 and not f[3].startswith("Z"):
            procs[int(f[0])] = (int(f[1]), int(f[2]), f[4])
    return procs
def descendants(root):
    procs, found, todo = processes(), set(), [root]
    while todo:
        parent = todo.pop()
        for child, (ppid, _, _) in procs.items():
            if ppid == parent and child not in found:
                found.add(child)
                todo.append(child)
    return found
def left_running(started):
    """This run's processes still alive: wywa's process group, which pty.fork made for it alone, and anything it started that was alive at q."""
    return [f"{p} {cmd}" for p, (_, pgid, cmd) in processes().items() if pgid == pid or p in started]

fails = []
def check(ok, what):
    print(("PASS " if ok else "FAIL ") + what)
    if not ok:
        fails.append(what)

t0 = time.time()
if test_agent:
    check(wait_for(r"\[y/N/v\]", 20), "first-run consent offers view")
    os.write(fd, b"v")
    check(wait_for(r"\[y/s/N\]", 60), "view shows both facts tiers and asks before enabling project details")
    check("Message sample for claude" in text(), "view lists the message sample under its receiving CLI")
    check("Facts for claude with project details (Tier 1)" in text(), "view names the exact tier")
    check(wait_for(r"opened in your browser", 15), "the story opens before consent")
    os.write(fd, b"y")
    check(wait_for(r"a agent notes", 20), "the key bar offers changes to the saved choice")
    with open(os.path.join(home, ".config/wywo/settings.json")) as f:
        check(json.load(f)["agent"] == {"agent": "claude", "agents": ["claude"], "tier": 1}, "yes at view saves Tier 1")
check(wait_for(r"prompts · .* sessions · .* read in", 60), "the one-line count")
check(wait_for(r"opened in your browser", 30), "the story opened in the browser")
check(any(l.startswith("open [") and l.endswith("story.html]") for l in call_lines()), "open was called with story.html")
os.write(fd, b"c")
check(wait_for(r"still being drawn|on your clipboard", 10), "c before or after the cards answers plainly")
check(wait_for(r"What did yours run while you were away\? npx wywa", 120), f"share files and the post ({time.time() - t0:.1f} s after start)")
if test_agent:
    pages = glob.glob(os.path.join(home, "**", "while-you-were-away-*", "story.html"), recursive=True)
    end = time.time() + 10
    ready = False
    while pages and not ready and time.time() < end:
        with open(pages[0]) as page:
            ready = '"tagline":{"text":"You set the tempo.","personal":false}' in page.read()
        if not ready:
            read(0.2)
    check(ready, "grounded notes arrive in the local story page")
    os.write(fd, b"a")
    end = time.time() + 10
    while text().count("[y/N/v]") < 2 and time.time() < end:
        read(0.2)
    check(text().count("[y/N/v]") >= 2, "a reopens the choice")
    os.write(fd, b"n")
    check(wait_for(r"Smarter mode is off\.", 10), "the key bar can turn smarter mode off")
    with open(os.path.join(home, ".config/wywo/settings.json")) as f:
        check(json.load(f)["agent"]["agent"] == "off", "off is remembered")
    with open(pages[0]) as page:
        check('id="wywo-insights" type="application/json">{"state":"none"}' in page.read(), "the local page is told when notes are turned off")
no_clip = os.environ.get("WYWO_EXPECT_NO_CLIP") == "1"
if no_clip:
    reason = os.environ.get("WYWO_NO_CLIP_REASON", "")
    check(bool(reason) and reason in text(), "the renderer's reason for no clip is printed")
    keyline = text().rstrip().split("\n")[-1].split("\r")[-1]
    check("show cards" in keyline and " link" not in keyline, f"the keys offer the cards and no link: {keyline.strip()}")
before = len(call_lines())
os.write(fd, b"c"); read(1.5)
os.write(fd, b"f"); read(1.5)
os.write(fd, b"x"); read(2.0)
os.write(fd, b"b"); read(2.0)
new = call_lines()[before:]
check(any(l.startswith("osascript [-e] [set the clipboard to (read (POSIX file") and "-wide.png" in l for l in new), "c copies the wide card through osascript")
if no_clip:
    check(any(l.startswith("open [-R]") and l.endswith("-wide.png]") for l in new), "f reveals the cards")
else:
    check(any(l.startswith("open [-R]") and l.endswith(".mp4]") for l in new), "f reveals the clip")
post_close = "What did yours run while you were away? npx wywa"
check(any(l.startswith("open [https://x.com/intent/post?text=") and post_close in unquote(l) for l in new), "x opens X's compose window with the post")
check(any(l.startswith("open [https://bsky.app/intent/compose?text=") and post_close in unquote(l) for l in new), "b opens Bluesky's compose window with the post")
if endpoint == "off":
    os.write(fd, b"l")
    check(wait_for(r"Sharing links is off\. Nothing was uploaded\.", 5), "l explains that links are off")
elif no_clip:
    os.write(fd, b"l")
    check(wait_for(r"A link needs the clip, and this machine made none", 5), "l says a link needs the clip")
else:
    os.write(fd, b"l")
    check(wait_for(r"A full share link uploads these files", 10), "l lists what would upload before asking")
    check(wait_for(r"make a link\? \[y/N\]", 15), "l asks before uploading")
    check(re.search(r"the clip's first frame +\d+ KB", text()) is not None, "the list names the clip's first frame, the link page's still, on its own line")
    os.write(fd, b"n\r")
    check(wait_for(r"Nothing was uploaded", 5), "no at the question uploads nothing")
    out_dir = cmd[cmd.index("--out-dir") + 1] if "--out-dir" in cmd else None
    stills_left = lambda: [p for p, _, _ in os.walk(out_dir) if os.path.basename(p).startswith(".still-")] if out_dir else []
    end = time.time() + 2
    while stills_left() and time.time() < end:
        read(0.1)
    stills = stills_left()
    check(out_dir is not None and not stills, f"the still is removed once the person says no: {stills or 'none left'}")
    os.write(fd, b"l")
    wait_for(r"(make a link\? \[y/N\].*){2}", 10)
    os.write(fd, b"y\r")
    published = r"✦ (http://127\.0\.0\.1:\d+/[A-Za-z0-9_-]{16})"
    check(wait_for(published, 60), "yes makes a link on the stand-in")
    link = re.search(published, text())
    check(link is not None and re.search(r"npx wywa --delete " + re.escape(link[1]) + r" [A-Za-z0-9_-]{43}", text()), "the delete command includes the full link and its code")
started = descendants(pid)
os.write(fd, b"q")
end = time.time() + 10
status = None
while time.time() < end and status is None:
    read(0.2)
    done, st = os.waitpid(pid, os.WNOHANG)
    if done:
        status = st
if status is None:
    os.kill(pid, 9)
    status = 9 << 8
exited = time.time()
check(os.WEXITSTATUS(status) == 0, "q quits with exit 0")
check("WYWO" not in text(), "WYWO never appears")
synthetic = sum(1 for pattern in (".c*", ".pi") for _ in glob.iglob(os.path.join(home, pattern, "**", "*.jsonl"), recursive=True))
recaps = glob.glob(os.path.join(home, "**", "while-you-were-away-*", "recap.json"), recursive=True)
if "--recap" in cmd:
    print("SKIP read only the synthetic home: --recap, no scan")
else:
    read_files = json.load(open(recaps[0]))["engine"]["filesRead"] if recaps else -1
    check(0 < read_files <= synthetic, f"read only the synthetic home: {read_files} files read, {synthetic} in the home")
# A child still alive when wywa exits is sent SIGTERM by wywa and SIGHUP by the kernel, and takes a moment to go,
# so this waits until this run's processes are gone rather than looking once. Other runs on the machine are not ours.
left = left_running(started)
while left and time.time() < exited + 10:
    time.sleep(0.1)
    left = left_running(started)
check(not left, f"none of this run's processes left running, {int((time.time() - exited) * 1000)} ms after wywa exited" + "".join(f"\n     still running: {l}" for l in left))
seen = []
for line in text().split("\n"):
    line = line.rstrip("\r").split("\r")[-1].rstrip()
    if line.strip() and (not seen or seen[-1] != line):
        seen.append(line)
print("\n".join(seen))
sys.exit(1 if fails else 0)
