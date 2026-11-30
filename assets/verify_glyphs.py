"""Catch tofu boxes before anyone has to look at the picture.

Consolas has no CJK glyphs, so a Chinese character drawn with the mono face
becomes an empty rectangle — that is exactly the 乱码 shipped in the overview
figure up to 1.4.4. Pillow draws a missing glyph as .notdef, which is the same
bitmap for every absent codepoint, so comparing a character against a private
use character detects tofu without a vision pass.
"""
import os
import sys

from PIL import ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

NOTDEF = "\ue123"  # private use area: guaranteed absent from both fonts


def glyph(font, ch):
    mask = font.getmask(ch)
    return (mask.size, bytes(mask))


def tofu_chars(font_path, text, size=19):
    font = ImageFont.truetype(font_path, size)
    blank = glyph(font, NOTDEF)
    return [ch for ch in text if glyph(font, ch) == blank]


def check(label, font_path, text, expect_tofu, results):
    found = tofu_chars(font_path, text)
    ok = len(found) == expect_tofu
    results.append(ok)
    print(
        "%-32s %-12s tofu=%d %-4s %r"
        % (label, os.path.basename(font_path), len(found), "OK" if ok else "FAIL", text)
    )


def main():
    from render import MONO as MONO_PATH, YAHEI as ZH_PATH, code_face, has_cjk, T

    results = []
    more_zh = T["zh"]["ov_more"]

    # the string that shipped broken: five ideographs with no mono coverage
    check("last row drawn with Consolas", MONO_PATH, more_zh, 5, results)
    check("last row drawn with YaHei", ZH_PATH, more_zh, 0, results)
    check("english last row in Consolas", MONO_PATH, T["en"]["ov_more"], 0, results)

    # whatever code_face() picks for a string must have full coverage
    for lang in ("zh", "en"):
        for key, value in T[lang].items():
            if not isinstance(value, str):
                continue
            font = code_face(lang, value, 19)
            covered = not tofu_chars(font.path, value)
            results.append(covered)
            if not covered:
                print("FAIL %s/%s -> %s" % (lang, key, font.path))

    print("mono-fed strings that still hold CJK: %s"
          % [k for l in ("zh", "en") for k, v in T[l].items()
             if isinstance(v, str) and has_cjk(v) and k == "ov_more"])
    print("OK" if all(results) else "FAILED")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())