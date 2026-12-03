"""Labels a score's spectrogram with its cues and the module's short-term loudness.

python3 scripts/spectrogram.py <spectrum.png> <meta.json> <out.png>

meta.json holds title, cues ({scene, startMs, endMs}) and shortTerm (LUFS every 100 ms).
"""
import json
import sys

from PIL import Image, ImageDraw, ImageFont

spec_path, meta_path, out_path = sys.argv[1:4]
spec = Image.open(spec_path).convert("RGB")
W, SH = spec.size
meta = json.load(open(meta_path))
cues = meta["cues"]
st = meta["shortTerm"]
total = max(c["endMs"] for c in cues) / 1000

TOP, CURVE, BOTTOM, LEFT = 64, 200, 64, 70
img = Image.new("RGB", (W + LEFT, TOP + SH + CURVE + BOTTOM), (8, 9, 12))
img.paste(spec, (LEFT, TOP))
d = ImageDraw.Draw(img)
try:
    font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 20)
    big = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 26)
except OSError:
    font = big = ImageFont.load_default()

r = meta["report"]
d.text((LEFT, 16), f"{meta['title']}  ·  {r['lufs']:.1f} LUFS, true peak {r['truePeak']:.1f} dBTP  ·  spectrum (log frequency) above, short-term loudness (3 s) below", fill=(230, 226, 218), font=big)
for hz, label in ((50, "50"), (200, "200"), (1000, "1k"), (5000, "5k"), (20000, "20k")):
    import math

    y = TOP + SH - (math.log(hz / 20) / math.log(24000 / 20)) * SH
    d.text((8, y - 10), label, fill=(120, 120, 130), font=font)

x_of = lambda t: LEFT + int(round(t / total * (W - 1)))
cy0 = TOP + SH + 16
cy1 = TOP + SH + CURVE - 8
lo, hi = -40.0, -8.0
for db in (-36, -28, -20, -12):
    y = cy1 - (db - lo) / (hi - lo) * (cy1 - cy0)
    d.line([(LEFT, y), (LEFT + W, y)], fill=(40, 42, 50))
    d.text((8, y - 10), f"{db}", fill=(120, 120, 130), font=font)
pts = [(x_of(k * 0.1), cy1 - (max(lo, min(hi, v if v > -200 else lo)) - lo) / (hi - lo) * (cy1 - cy0)) for k, v in enumerate(st)]
d.line(pts, fill=(160, 190, 255), width=2)

for k, c in enumerate(cues):
    x = x_of(c["startMs"] / 1000)
    if k:
        d.line([(x, TOP), (x, TOP + SH + CURVE)], fill=(255, 190, 120), width=2)
    d.text((x + 6, TOP + SH + CURVE + 10 + (k % 2) * 24), f"{c['scene']} {c['startMs'] / 1000:.1f}s", fill=(255, 206, 150), font=font)
img.save(out_path)
