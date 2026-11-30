"""Check the rendered README illustrations for clipping risk.

Reports each image's content bounding box and rejects any non-background pixel
inside a 6px band along the canvas edge (a sign of text running off-frame).
"""

import os
import sys
from PIL import Image

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets")
LANGS = ("zh", "en")
NAMES = ("overview.png", "hover-card.png", "lifecycle.png")
EDGE = 6


def differs(px, x, y, bg):
    p = px[x, y]
    return abs(p[0] - bg[0]) + abs(p[1] - bg[1]) + abs(p[2] - bg[2]) > 24


def scan(path):
    img = Image.open(path).convert("RGB")
    w, h = img.size
    bg = img.getpixel((0, 0))
    px = img.load()

    edge = 0
    for y in range(h):
        for x in range(w):
            if (x < EDGE or y < EDGE or x >= w - EDGE or y >= h - EDGE) and differs(px, x, y, bg):
                edge += 1

    minx, miny, maxx, maxy = w, h, -1, -1
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            if differs(px, x, y, bg):
                minx = min(minx, x)
                miny = min(miny, y)
                maxx = max(maxx, x)
                maxy = max(maxy, y)

    label = "/".join(path.replace("\\", "/").split("/assets/")[1:])
    print(f"{label:22s} {w}x{h}  bbox=({minx},{miny})-({maxx},{maxy})"
          f"  right={w - 1 - maxx}  bottom={h - 1 - maxy}  edge_pixels={edge}")
    return edge


bad = 0
for lang in LANGS:
    for name in NAMES:
        bad += scan(os.path.join(OUT, lang, name))
print("OK" if bad == 0 else f"FAIL: {bad} edge pixels")
sys.exit(1 if bad else 0)