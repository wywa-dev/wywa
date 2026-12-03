#!/usr/bin/env python3
"""Runs wywo in a pseudo-terminal inside the Linux container and answers Cisco's question.

--answer y or n types that at "Download it? [y/N]"; --answer none fails if the question appears.
Waits for the share files and the post, presses q, and writes what the terminal showed, without
escape codes, to --log. Exits with wywo's exit code, or 90 when the question came unexpectedly
or the share files never appeared.
usage: openh264-pty.py --answer y|n|none --log FILE -- <command...>
"""
import os, pty, re, select, sys, time

args = sys.argv[1:]
answer = args[args.index("--answer") + 1]
log = args[args.index("--log") + 1]
cmd = args[args.index("--") + 1:]
env = dict(os.environ, COLUMNS="120", LINES="40", TERM="xterm-256color")
env.update(WYWO_LINK_ENDPOINT="off", WYWO_LINK_TEST="1")
env.pop("CI", None)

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
def text():
    return re.sub(rb"\x1b(\[[0-9;?]*[A-Za-z]|_G[^\x1b]*\x1b\\|\][^\x07]*\x07|[=>])", b"", screen).decode("utf8", "replace")
def wait_for(pattern, seconds):
    end = time.time() + seconds
    while time.time() < end:
        read(0.2)
        if re.search(pattern, text()):
            return True
    return False

bad = None
done = r"What did yours run while you were out\? npx whileyouwereout"
asked = wait_for(r"Download it\? \[y/N\]|" + done, 240) and re.search(r"Download it\? \[y/N\]", text())
if asked:
    if answer == "none":
        bad = "the question appeared"
    else:
        os.write(fd, answer.encode() + b"\r")
if not wait_for(done, 240):
    bad = bad or "the share files and the post never appeared"
read(1.0)
os.write(fd, b"q")
status = None
end = time.time() + 15
while time.time() < end and status is None:
    read(0.2)
    got, st = os.waitpid(pid, os.WNOHANG)
    if got:
        status = st
if status is None:
    os.kill(pid, 9)
    os.waitpid(pid, 0)
    bad = bad or "q did not quit"
with open(log, "w") as f:
    f.write(text())
if bad:
    print(f"openh264-pty: {bad}", file=sys.stderr)
    sys.exit(90)
sys.exit(os.WEXITSTATUS(status))
