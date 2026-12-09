#!/usr/bin/env python3
"""A stand-in terminal for measuring the in-terminal surface without a window.

Runs a command in a pty and answers it the way a terminal would: device attributes, text-area
size, the Kitty graphics query, and the first frame's acknowledgement. It reads every frame back
(temp file, inline zlib or iTerm2 PNG) and checks its size, so a frame counts only when its
pixels arrived whole. It draws nothing, so its timings exclude a real terminal's decode and paint.

  pty-term.py [--mode kitty|kitty-direct|iterm|none] [--cols 120 --rows 50 --cell 10x20]
              [--until-first-frame] [--save-frame N FILE.rgb] [--json FILE] -- command...

For synthetic PTY tests, --resize-after N[+MS] COLS ROWS CELL changes the pane after frame N.
--send-after-frame N KEY or --send-on TEXT KEY sends a key or signal. Join keys with commas
to send them together and suffix a key with @MS to delay it.
--transcript FILE records the raw terminal output.
"""
import argparse, base64, collections, fcntl, json, os, pty, re, select, signal, struct, sys, termios, time, zlib

ap = argparse.ArgumentParser()
ap.add_argument("--mode", default="kitty")
ap.add_argument("--cols", type=int, default=120)
ap.add_argument("--rows", type=int, default=50)
ap.add_argument("--cell", default="10x20")
ap.add_argument("--until-first-frame", action="store_true")
ap.add_argument("--save-frame", nargs=2)
ap.add_argument("--transcript")
ap.add_argument("--send-on", nargs=2, action="append", default=[], metavar=("TEXT", "KEY"))
ap.add_argument("--send-after-frame", nargs=2, metavar=("N", "KEY"))
ap.add_argument("--resize-after", nargs=4, action="append", default=[], metavar=("N", "COLS", "ROWS", "CELL"))
ap.add_argument("--timeout", type=float, default=120)
ap.add_argument("--json")
ap.add_argument("--quit-after")
ap.add_argument("--late-reply-ms", type=int, default=0)
ap.add_argument("--late-reply-after-exit", metavar="PIDFILE",
                help="send the late reply only after the player PID in PIDFILE exits")
ap.add_argument("cmd", nargs=argparse.REMAINDER)
a = ap.parse_args()
cmd = a.cmd[1:] if a.cmd and a.cmd[0] == "--" else a.cmd
cw, ch = map(int, a.cell.split("x"))
t0 = time.monotonic()
transcript = bytearray()
actions = collections.deque(a.send_on)
seen = 0
CSI = re.compile(rb"\x1b\[[0-?]*[ -/]*[@-~]")
jobs = []
inputs = []
resizes = []


def schedule(ms, action, *args):
    if not ms:
        action(*args)
        return
    jobs.append((time.monotonic() + ms / 1000, action, args))
    jobs.sort(key=lambda job: job[0])


def player_running(pidfile):
    if pidfile is None:
        return False
    with open(pidfile) as file:
        player = int(file.read())
    try:
        os.kill(player, 0)
    except ProcessLookupError:
        return False
    return True


def pane_size(cols, rows, cell):
    cw, ch = (int(x) for x in cell.split("x"))
    return rows, cols, cols * cw, rows * ch


size = pane_size(a.cols, a.rows, a.cell)
px_w, px_h = initial_px = size[2:]
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", *size))
    if a.mode == "iterm":
        os.environ["TERM_PROGRAM"] = "iTerm.app"
    else:
        os.environ.pop("TERM_PROGRAM", None)
        os.environ.pop("LC_TERMINAL", None)
    os.environ.pop("TMUX", None)
    os.environ["TERM"] = "xterm-256color"
    os.execvp(cmd[0], cmd)


def resize(cols, rows, cell):
    global px_w, px_h
    size = pane_size(cols, rows, cell)
    px_w, px_h = size[2:]
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", *size))
    resizes.append((time.monotonic() - t0) * 1000)

buf = b""
frames = []
placements = []
first = None
ack_sent = False
errors = []
total = 0
APC = re.compile(rb"\x1b_G([^;\x1b]*)(?:;([^\x1b]*))?\x1b\\")
OSC = re.compile(rb"\x1b\]1337;File=([^:]*):([^\x07]*)\x07")
CUP = re.compile(rb"\x1b\[(\d+);(\d+)H")
pending = None
quit_sent = False
late_reply_at = None
late_reply_byte = None


def keys(ctrl):
    return dict(kv.split("=", 1) for kv in ctrl.decode().split(",") if "=" in kv)


def png_size(data):
    return struct.unpack(">II", data[16:24]) if data[:8] == b"\x89PNG\r\n\x1a\n" else None


def send(key):
    signals = {"sigint": signal.SIGINT, "sigterm": signal.SIGTERM, "sighup": signal.SIGHUP}
    if key in signals:
        os.kill(pid, signals[key])
    else:
        keys = {
            "ctrl-c": b"\x03", "double-ctrl-c": b"\x03\x03", "escape": b"\x1b",
            "arrow-up": b"\x1b[A", "device-attributes": b"\x1b[?62;4c",
            "kitty-ack": b"\x1b_Gi=1,p=1;OK\x1b\\", "version": b"\x1bP>|stand-in\x1b\\",
        }
        os.write(fd, keys.get(key, key.encode()))
    inputs.append((time.monotonic() - t0) * 1000)


def send_keys(spec):
    for item in spec.split(","):
        key, _, delay = item.partition("@")
        schedule(int(delay or "0"), send, key)


def got_frame(w, h, rgb):
    global first
    now = (time.monotonic() - t0) * 1000
    if first is None:
        first = now
    frames.append(now)
    for frame, cols, rows, cell in a.resize_after:
        n, _, delay = frame.partition("+")
        if len(frames) == int(n):
            schedule(int(delay or "0"), resize, int(cols), int(rows), cell)
    if a.send_after_frame and len(frames) == int(a.send_after_frame[0]):
        send_keys(a.send_after_frame[1])
    if a.save_frame and len(frames) == int(a.save_frame[0]) and rgb is not None:
        open(a.save_frame[1], "wb").write(rgb)
        open(a.save_frame[1] + ".size", "w").write(f"{w}x{h}\n")


def handle():
    global buf, pending, ack_sent, late_reply_at
    while True:
        m, o = APC.search(buf), OSC.search(buf)
        if o and (not m or o.start() < m.start()):
            data = base64.b64decode(o.group(2))
            size = png_size(data)
            if size is None:
                errors.append("iterm frame is not a PNG")
            else:
                got_frame(size[0], size[1], None)
            buf = buf[o.end():]
            continue
        if not m:
            break
        k, payload = keys(m.group(1)), m.group(2) or b""
        at = CUP.findall(buf[:m.start()]) if k.get("a") == "T" else []
        buf = buf[m.end():]
        if k.get("a") == "q":
            if a.mode in ("kitty", "kitty-direct"):
                ok = k.get("t") != "t" or a.mode == "kitty"
                if k.get("t") == "t":
                    try:
                        os.remove(base64.b64decode(payload).decode())
                    except OSError:
                        pass
                if ok:
                    os.write(fd, f"\x1b_Gi={k['i']};OK\x1b\\".encode())
                else:
                    os.write(fd, f"\x1b_Gi={k['i']};EBADF:Failed to read image file\x1b\\".encode())
            continue
        if k.get("a") == "T" or pending is not None:
            if pending is None:
                pending = (k, b"", at[-1] if at else ())
            pending = (pending[0], pending[1] + payload, pending[2])
            if k.get("m") == "1":
                continue
            pk, data, cursor = pending
            pending = None
            w, h = int(pk["s"]), int(pk["v"])
            if pk.get("t") == "t":
                path = base64.b64decode(data).decode()
                try:
                    rgb = open(path, "rb").read()
                    os.remove(path)
                except OSError as e:
                    errors.append(f"frame file: {e}")
                    continue
            else:
                rgb = base64.b64decode(data)
                if pk.get("o") == "z":
                    rgb = zlib.decompress(rgb)
            if len(rgb) != w * h * 3:
                errors.append(f"frame {len(frames)}: {len(rgb)} bytes for {w}x{h}")
                continue
            placement = [w, h, int(pk["c"]), int(pk["r"]), *map(int, cursor)]
            if not placements or placements[-1] != placement:
                placements.append(placement)
            got_frame(w, h, rgb)
            if "q" not in pk and not ack_sent:
                ack_sent = True
                os.write(fd, f"\x1b_Gi={pk['i']},p={pk.get('p', '1')};OK\x1b\\".encode())
    if b"\x1b[14t" in buf:
        buf = buf.replace(b"\x1b[14t", b"")
        os.write(fd, f"\x1b[4;{px_h};{px_w}t".encode())
    if b"\x1b[c" in buf:
        buf = buf.replace(b"\x1b[c", b"")
        os.write(fd, b"\x1b[?62;4c")
        if a.late_reply_ms:
            late_reply_at = time.monotonic() + a.late_reply_ms / 1000
    if len(buf) > 64 << 20:
        buf = buf[-(1 << 20):]


def find_after_csi(raw, needle):
    plain = bytearray()
    raw_end = []
    pos = 0
    for m in CSI.finditer(raw):
        if m.start() > pos:
            plain.extend(raw[pos:m.start()])
            raw_end.extend(range(pos + 1, m.start() + 1))
        pos = m.end()
    if pos < len(raw):
        plain.extend(raw[pos:])
        raw_end.extend(range(pos + 1, len(raw) + 1))
    idx = plain.find(needle)
    if idx < 0:
        return None
    end = idx + len(needle)
    return raw_end[end - 1] if end > 0 else 0


status = None
while time.monotonic() - t0 < a.timeout:
    now = time.monotonic()
    wait = min(0.25, max(0, jobs[0][0] - now)) if jobs else 0.25
    if late_reply_at is not None:
        wait = min(wait, max(0, late_reply_at - now))
    r, _, _ = select.select([fd], [], [], wait)
    if r:
        try:
            chunk = os.read(fd, 1 << 20)
        except OSError:
            chunk = b""
        if not chunk:
            break
        total += len(chunk)
        buf += chunk
        handle()
        if a.transcript or a.quit_after or actions:
            transcript.extend(chunk)
        while actions:
            needle, key = actions[0]
            pos = find_after_csi(bytes(transcript[seen:]), needle.encode())
            if pos is None:
                break
            send_keys(key)
            actions.popleft()
            seen += pos
        if a.until_first_frame and first is not None:
            break
    else:
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            status = os.waitstatus_to_exitcode(st)
            break
    if late_reply_at is not None and time.monotonic() >= late_reply_at:
        if player_running(a.late_reply_after_exit):
            late_reply_at = time.monotonic() + 0.02
        else:
            os.write(fd, f"\x1b[6;{ch};{cw}t".encode())
            late_reply_byte = total
            late_reply_at = None
    while jobs and jobs[0][0] <= time.monotonic():
        _, action, args = jobs.pop(0)
        action(*args)
    if a.quit_after and not quit_sent and late_reply_at is None and a.quit_after.encode() in transcript:
        os.write(fd, b"q")
        quit_sent = True
if status is None:
    if a.until_first_frame or time.monotonic() - t0 >= a.timeout:
        try:
            if a.until_first_frame:
                os.kill(pid, signal.SIGTERM)
            else:
                os.killpg(pid, signal.SIGKILL)
                errors.append("PTY timed out")
        except OSError:
            pass
    # A process cannot finish exiting while its terminal still holds unread output, so keep draining.
    while status is None:
        r, _, _ = select.select([fd], [], [], 0.02)
        if r:
            try:
                chunk = os.read(fd, 1 << 20)
                if a.transcript:
                    transcript.extend(chunk)
            except OSError:
                pass
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            status = os.waitstatus_to_exitcode(st)
span = (frames[-1] - frames[0]) / 1000 if len(frames) > 1 else 0
out = {
    "mode": a.mode,
    "cols": a.cols,
    "rows": a.rows,
    "pxW": initial_px[0],
    "pxH": initial_px[1],
    "exit": status,
    "enterToFirstFrameReceivedMs": None if first is None else round(first, 1),
    "frames": len(frames),
    "fps": round((len(frames) - 1) / span, 1) if span else None,
    "bytesFromChild": total,
    "lateReplyAtByte": late_reply_byte,
    "errors": errors[:5],
    "placements": placements,
    "resizesMs": resizes,
    "inputs": len(inputs),
    "lastInputToExitMs": None if not inputs else (time.monotonic() - t0) * 1000 - inputs[-1],
    "canonicalInput": bool(termios.tcgetattr(fd)[3] & termios.ICANON),
}
if a.transcript:
    with open(a.transcript, "wb") as capture:
        capture.write(transcript)
if a.json:
    open(a.json, "w").write(json.dumps(out) + "\n")
else:
    print(json.dumps(out))
sys.exit(0 if (first is not None or a.mode == "none") and not actions else 1)
