"""Check rendered README images for content touching the canvas edge (clipping risk)."""

import os
import sys
from PIL import Image

OUT = r"D:\APPLICATION\DeepSeek-Hardness\workplace1\dsh-better-workplace\assets"
EDGE = 6  # px band considered "touching the edge"


def bg_of(img):
    return img.getpixel((0, 0))


def scan(path):
    img = Image.open(path).convert("RGB")
    w, h = img.size
    bg = bg_of(img)
    px = img.load()

    def differs(x, y):
        p = px[x, y]
        return abs(p[0] - bg[0]) + abs(p[1] - bg[1]) + abs(p[2] - bg[2]) > 24

    hits = []
    for y in range(h):
        for x in range(w):
            if x < EDGE or y < EDGE or x >= w - EDGE or y >= h - EDGE:
                if differs(x, y):
                    hits.append((x, y))
    # bounding box of all non-background content
    minx, miny, maxx, maxy = w, h, -1, -1
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            if differs(x, y):
                if x < minx:
                    minx = x
                if y < miny:
                    miny = y
                if x > maxx:
                    maxx = x
                if y > maxy:
                    maxy = y
    print(f"{os.path.basename(path):18s} {w}x{h}  content bbox=({minx},{miny})-({maxx},{maxy})"
          f"  right_margin={w - 1 - maxx}  bottom_margin={h - 1 - maxy}"
          f"  edge_pixels={len(hits)}")
    return len(hits)


bad = 0
for name in ("overview.png", "hover-card.png", "lifecycle.png"):
    bad += scan(os.path.join(OUT, name))
sys.exit(1 if bad else 0)