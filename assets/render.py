"""Render the README illustrations for dsh-better-workplace, in both languages.

Outputs PNGs into <repo>/assets/<lang>/ — `zh` and `en` are drawn from the same
layout with a different string table, so the two sets stay in step.

Fonts: Microsoft YaHei (Chinese), Segoe UI (Latin), Consolas (code).
"""

import os
from PIL import Image, ImageDraw, ImageFont

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO, "assets")

YAHEI = r"C:\Windows\Fonts\msyh.ttc"
YAHEI_BD = r"C:\Windows\Fonts\msyhbd.ttc"
SEGOE = r"C:\Windows\Fonts\segoeui.ttf"
SEGOE_BD = r"C:\Windows\Fonts\segoeuib.ttf"
MONO = r"C:\Windows\Fonts\consola.ttf"
MONO_BD = r"C:\Windows\Fonts\consolab.ttf"

INK = (28, 32, 38)
MUTED = (108, 116, 128)
FAINT = (156, 163, 175)
LINE = (222, 226, 232)
BG = (255, 255, 255)
PANEL = (248, 249, 251)
GREEN = (22, 132, 91)
GREEN_BG = (233, 248, 241)
RED = (190, 52, 52)
RED_BG = (253, 236, 236)
BLUE = (37, 99, 196)
BLUE_BG = (234, 241, 253)
AMBER = (166, 106, 12)
AMBER_BG = (253, 246, 232)
GREY = (140, 148, 160)

_cache = {}


def sz(lang, size):
    return size * (0.94 if lang == "en" else 1.0)


def face(lang, size, bold=False, mono=False):
    if mono:
        path = MONO_BD if bold else MONO
        px = round(size)
    elif lang == "en":
        path = SEGOE_BD if bold else SEGOE
        px = round(sz(lang, size))
    else:
        path = YAHEI_BD if bold else YAHEI
        px = round(size)
    key = (path, px)
    if key not in _cache:
        _cache[key] = ImageFont.truetype(path, px)
    return _cache[key]


# Consolas carries no CJK glyphs: anything drawn with the mono face must stay
# ASCII. A stray Chinese character renders as a tofu box (the 乱码 in 1.4.4),
# so the code face is chosen per string instead of per block.
CJK_RANGES = (
    (0x2E80, 0x9FFF),   # radicals, kana, CJK unified ideographs
    (0xF900, 0xFAFF),   # compatibility ideographs
    (0xFE30, 0xFE4F),   # CJK compatibility forms
    (0xFF00, 0xFFEF),   # full-width forms and punctuation
    (0x3000, 0x303F),   # CJK punctuation
)


def has_cjk(text):
    return any(
        lo <= ord(ch) <= hi for ch in text for lo, hi in CJK_RANGES
    )


def code_face(lang, text, size, bold=False):
    """Mono for pure ASCII, the text face as soon as a CJK glyph shows up."""
    if has_cjk(text):
        return face(lang, size, bold=bold)
    return face(lang, size, bold=bold, mono=True)


def tw(draw, text, font):
    box = draw.textbbox((0, 0), text, font=font)
    return box[2] - box[0], box[3] - box[1]


def wrap(draw, text, font, maxw):
    """Greedy wrap on spaces; returns at most the lines that fit naturally."""
    words = text.split(" ")
    if len(words) == 1:
        return [text]
    lines, cur = [], words[0]
    for word in words[1:]:
        cand = cur + " " + word
        if tw(draw, cand, font)[0] <= maxw:
            cur = cand
        else:
            lines.append(cur)
            cur = word
    lines.append(cur)
    return lines


def rrect(draw, box, radius, fill=None, outline=None, width=1):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


class Rec:
    """Transparent ImageDraw wrapper that records every text bounding box."""

    def __init__(self, draw):
        self.draw = draw
        self.boxes = []

    def text(self, xy, text, **kw):
        try:
            box = self.draw.textbbox(xy, text, font=kw.get("font"))
            self.boxes.append((box, text))
        except Exception:
            pass
        return self.draw.text(xy, text, **kw)

    def __getattr__(self, name):
        return getattr(self.draw, name)

    def overlaps(self):
        found = []
        n = len(self.boxes)
        for i in range(n):
            a, ta = self.boxes[i]
            for j in range(i + 1, n):
                b, tb = self.boxes[j]
                ox = min(a[2], b[2]) - max(a[0], b[0])
                oy = min(a[3], b[3]) - max(a[1], b[1])
                if ox > 2 and oy > 2:
                    found.append((ta, tb, ox, oy))
        return found


def report(d, lang, name):
    bad = d.overlaps()
    print(f"[{lang}/{name}] text boxes={len(d.boxes)} overlaps={len(bad)}")
    for a, b, ox, oy in bad[:12]:
        print(f"   ! {a!r} x {b!r} (ox={ox}px oy={oy}px)")


# ──────────────────────────────────────────────────────────────
# String tables
# ──────────────────────────────────────────────────────────────
T = {
    "zh": {
        "ov_title": "dsh-better-workplace",
        "ov_sub": "每个对话一个目录，按类型分好；工作区根目录不再堆文件",
        "ov_before": "之前",
        "ov_after": "之后",
        "ov_more": "…还有几十个",
        "ov_notes": ["对话开始于 14:54:30", "对话开始于 15:07:12", "对话开始于 16:11:04", "会话 → 目录映射"],
        "ov_legend": "目录名 = 第一条消息到达的秒（本地时间 YYYYMMDDHHmmss）",
        "hc_title": "侧栏会话卡片：时间改成绝对时刻",
        "hc_sub": "原来显示「3 分钟前」，现在显示与目录名逐位一致的日期时间",
        "hc_card1_t": "把爬虫结果整理成表格",
        "hc_card2_t": "新对话（还没发消息）",
        "hc_old": "3 分钟前",
        "hc_old2": "3 天前",
        "hc_status1": "已完成",
        "hc_status2": "空闲",
        "hc_note1": "有目录的对话：与文件夹名 20261130145430 逐位一致",
        "hc_note2": "草稿：显示此刻，发第一条消息后即锁定为目录名",
        "hc_why_t": "为什么需要宿主路由",
        "hc_why": [
            "浏览器侧能读到的 SessionSummary 只有 updatedAt（最后活动时间），没有创建时间；",
            "所以宿主发布 /better-workplace/api/sessions → { sessionId: { dir, at } }，",
            "客户端渲染成 YYYY-MM-DD HH:mm:ss，并只隐藏会话卡片自身那行相对时间。",
        ],
        "hc_slot": "插槽：sidebar.session.row.hover  ·  隐藏规则：[class*=\"hoverTime\"] + :has([class*=\"hoverStatus\"])",
        "lc_title": "目录生命周期：开窗不建目录，第一条消息才建",
        "lc_sub": "误开的窗口关掉后不留任何东西；空壳目录只在确认无文件时回收",
        "lc_rows": [
            ("新建对话", "session/created → adopt()", "标记为 pending，不建目录；提示写「本会话还没有产出目录」", AMBER, AMBER_BG),
            ("一小时后关闭", "session/disposed", "pending 会话直接放行，磁盘上什么都没有", GREY, PANEL),
            ("发第一条消息", "user/message（其 time 即命名时刻）", "mkdir workplace/20261130145430/{docs,src,data,assets,tmp}", GREEN, GREEN_BG),
            ("模型写文件", "tools.guard()", "写根目录拒绝 / 写自己目录放行 / 写别的会话目录拒绝", BLUE, BLUE_BG),
            ("重启后恢复", "systemPrompt.context()", "每轮装配回填 at，卡片时间与目录名一致", BLUE, BLUE_BG),
            ("回收空壳", "adopt / disposed / 装配三处", "只删「仅含空分类目录」的目录，有任一真实文件即保留", RED, RED_BG),
        ],
        "lc_key": [
            "关键点：目录名取自第一条 user/message 事件自带的 time，不用 header.createdAt ——",
            "后者是开窗时刻，窗口放了多久，名字就会偏多久。",
        ],
    },
    "en": {
        "ov_title": "dsh-better-workplace",
        "ov_sub": "One folder per conversation, sorted by kind — no more clutter in the workspace root",
        "ov_before": "Before",
        "ov_after": "After",
        "ov_more": "… and dozens more",
        "ov_notes": ["started 14:54:30", "started 15:07:12", "started 16:11:04", "SessionId → folder"],
        "ov_legend": "Folder name = the second the first message arrived (local time, YYYYMMDDHHmmss)",
        "hc_title": "Sidebar session card: the time becomes an absolute instant",
        "hc_sub": "\"3 minutes ago\" becomes a date-time that matches the folder name character for character",
        "hc_card1_t": "Organize the scraper results into a spreadsheet",
        "hc_card2_t": "New conversation (no message yet)",
        "hc_old": "3 minutes ago",
        "hc_old2": "3 days ago",
        "hc_status1": "Done",
        "hc_status2": "Idle",
        "hc_note1": "A session with a folder: matches 20261130145430 character for character",
        "hc_note2": "Draft: shows the current instant, locked to the folder name after the first message",
        "hc_why_t": "Why the host route",
        "hc_why": [
            "The SessionSummary a browser can read carries only updatedAt (last activity), no creation time.",
            "So the host publishes /better-workplace/api/sessions → { sessionId: { dir, at } },",
            "and the client renders at as YYYY-MM-DD HH:mm:ss, hiding only the session card's own relative line.",
        ],
        "hc_slot": "slot: sidebar.session.row.hover  ·  hide rule: [class*=\"hoverTime\"] + :has([class*=\"hoverStatus\"])",
        "lc_title": "Folder lifecycle: a draft allocates nothing, the first message allocates it",
        "lc_sub": "A window opened by mistake leaves nothing behind; the empty shell is recycled only when it holds no file",
        "lc_rows": [
            ("New conversation", "session/created → adopt()", "marked pending, no folder; the prompt says the folder is not there yet", AMBER, AMBER_BG),
            ("Closed an hour later", "session/disposed", "a pending session passes straight through — nothing on disk at all", GREY, PANEL),
            ("First message", "user/message (its own time names it)", "mkdir workplace/20261130145430/{docs,src,data,assets,tmp}", GREEN, GREEN_BG),
            ("Model writes a file", "tools.guard()", "root denied / own folder allowed / sibling session denied", BLUE, BLUE_BG),
            ("Restored after a restart", "systemPrompt.context()", "every assembly backfills at, so card and folder name agree", BLUE, BLUE_BG),
            ("Empty shell recycled", "adopt, disposed, or assembly", "only a folder with nothing but empty category dirs goes; one real file protects it", RED, RED_BG),
        ],
        "lc_key": [
            "Key: the name comes from the event's own time on the first user/message, not header.createdAt —",
            "the latter is when the window was opened, so a window left open is named that far in the past.",
        ],
    },
}


# ──────────────────────────────────────────────────────────────
# 1. overview.png — before / after
# ──────────────────────────────────────────────────────────────
def overview(lang):
    s = T[lang]
    W, H = 1420, 780
    img = Image.new("RGB", (W, H), BG)
    d = Rec(ImageDraw.Draw(img))

    f_title = face(lang, 40, bold=True)
    f_sub = face(lang, 20)
    f_head = face(lang, 25, bold=True)
    f_tag = face(lang, 17)
    f_mono = face(lang, 19, mono=True)
    f_tree = face(lang, 18, bold=True)

    d.text((60, 44), s["ov_title"], font=f_title, fill=INK)
    d.text((60, 100), s["ov_sub"], font=f_sub, fill=MUTED)

    lx, ly, lw = 60, 168, 470
    rrect(d, (lx, ly, lx + lw, ly + 540), 16, fill=RED_BG, outline=(243, 205, 205))
    d.text((lx + 24, ly + 20), s["ov_before"], font=f_head, fill=RED)
    d.text((lx + 24, ly + 56), "workplace/", font=face(lang, 19), fill=INK)

    files = ["script.py", "output.csv", "data.json", "report.md", "image.png",
             "temp.log", "test.py", "result.txt", s["ov_more"]]
    y = ly + 100
    for i, name in enumerate(files):
        last = i == len(files) - 1
        d.text((lx + 40, y), "└── " if last else "├── ", font=f_mono, fill=FAINT)
        d.text((lx + 92, y), name, font=code_face(lang, name, 19), fill=MUTED if last else INK)
        y += 34

    ax = lx + lw + 46
    d.line((ax, ly + 268, ax + 78, ly + 268), fill=(203, 210, 220), width=3)
    d.polygon([(ax + 78, ly + 268), (ax + 62, ly + 259), (ax + 62, ly + 277)], fill=(203, 210, 220))

    rx, ry, rw = ax + 150, 168, 640
    rrect(d, (rx, ry, rx + rw, ry + 540), 16, fill=GREEN_BG, outline=(190, 228, 213))
    d.text((rx + 24, ry + 20), s["ov_after"], font=f_head, fill=GREEN)
    d.text((rx + 24, ry + 56), "workplace/", font=face(lang, 19), fill=INK)

    tree = [
        (0, "20261130145430/", INK, True),
        (1, "docs/", MUTED, False),
        (1, "src/", MUTED, False),
        (1, "data/", MUTED, False),
        (1, "assets/", MUTED, False),
        (1, "tmp/", MUTED, False),
        (0, "20261130150712/", INK, True),
        (1, "docs/", MUTED, False),
        (1, "src/", MUTED, False),
        (0, "20261130161104/", INK, True),
        (1, "src/", MUTED, False),
        (1, "data/", MUTED, False),
        (0, ".dsh-better-workplace.json", FAINT, False),
    ]
    y = ry + 100
    for depth, name, color, strong in tree:
        pad = 40 + depth * 34
        d.text((rx + pad, y), "└── ", font=f_mono, fill=FAINT)
        d.text((rx + pad + 52, y), name, font=f_tree if strong else f_mono, fill=color)
        y += 32

    notes = [
        (ry + 100 + 0 * 32, s["ov_notes"][0]),
        (ry + 100 + 6 * 32, s["ov_notes"][1]),
        (ry + 100 + 9 * 32, s["ov_notes"][2]),
        (ry + 100 + 12 * 32, s["ov_notes"][3]),
    ]
    for ny, text in notes:
        w, _ = tw(d, text, f_tag)
        rrect(d, (rx + rw - 26 - w - 20, ny - 3, rx + rw - 26, ny + 27), 8, fill=BG)
        d.text((rx + rw - 26 - w - 10, ny + 1), text, font=f_tag, fill=MUTED)

    d.text((60, 730), s["ov_legend"], font=face(lang, 19), fill=MUTED)

    report(d, lang, "overview")
    out = os.path.join(OUT, lang, "overview.png")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    img.save(out)
    print("wrote", out)


# ──────────────────────────────────────────────────────────────
# 2. hover-card.png — sidebar hover cards
# ──────────────────────────────────────────────────────────────
def hover_card(lang):
    s = T[lang]
    W, H = 1180, 740
    img = Image.new("RGB", (W, H), (247, 248, 250))
    d = Rec(ImageDraw.Draw(img))

    f_title = face(lang, 34, bold=True)
    f_sub = face(lang, 19)
    f_card = face(lang, 20, bold=True)
    f_body = face(lang, 18)
    f_mono = face(lang, 18, mono=True)
    f_stamp = face(lang, 19, bold=True)
    f_dot = face(lang, 17)

    d.text((56, 40), s["hc_title"], font=f_title, fill=INK)
    d.text((56, 90), s["hc_sub"], font=f_sub, fill=MUTED)

    def card(x, y, w, title, path, stamp, stamp_old, status, status_color, note):
        rrect(d, (x + 6, y + 8, x + w + 6, y + 226), 14, fill=(232, 235, 240))
        rrect(d, (x, y, x + w, y + 218), 14, fill=BG, outline=(224, 228, 235))

        cy = y + 20
        for line in wrap(d, title, f_card, w - 52):
            d.text((x + 24, cy), line, font=f_card, fill=INK)
            cy += 26
        d.text((x + 24, cy + 4), path, font=f_mono, fill=MUTED)

        cy += 44
        ow, _ = tw(d, stamp_old, f_body)
        d.text((x + 24, cy), stamp_old, font=f_body, fill=FAINT)
        d.line((x + 22, cy + 12, x + 26 + ow, cy + 12), fill=FAINT, width=2)
        d.text((x + 34 + ow, cy), "→", font=f_body, fill=FAINT)
        d.text((x + 74 + ow, cy), stamp, font=f_stamp, fill=BLUE)

        d.ellipse((x + 26, cy + 44, x + 38, cy + 56), fill=status_color)
        d.text((x + 48, cy + 40), status, font=f_dot, fill=MUTED)

        ny = y + 238
        for line in wrap(d, note, face(lang, 16), w - 8):
            d.text((x + 4, ny), line, font=face(lang, 16), fill=MUTED)
            ny += 22

    card(56, 148, 500, s["hc_card1_t"],
         r"D:\…\workplace1\20261130145430",
         "2026-11-30 14:54:30", s["hc_old"], s["hc_status1"], GREEN, s["hc_note1"])

    card(624, 148, 500, s["hc_card2_t"],
         r"D:\…\workplace1",
         "2026-11-30 16:35:36", s["hc_old2"], s["hc_status2"], GREY, s["hc_note2"])

    rrect(d, (56, 442, 1124, 612), 12, fill=PANEL, outline=LINE)
    d.text((80, 464), s["hc_why_t"], font=face(lang, 20, bold=True), fill=INK)
    yy = 498
    for line in s["hc_why"]:
        d.text((80, yy), line, font=face(lang, 17), fill=MUTED)
        yy += 32

    d.text((56, 644), s["hc_slot"], font=face(lang, 16), fill=FAINT)

    report(d, lang, "hover-card")
    out = os.path.join(OUT, lang, "hover-card.png")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    img.save(out)
    print("wrote", out)


# ──────────────────────────────────────────────────────────────
# 3. lifecycle.png — folder lifecycle
# ──────────────────────────────────────────────────────────────
def lifecycle(lang):
    s = T[lang]
    W, H = 1240, 880
    img = Image.new("RGB", (W, H), BG)
    d = Rec(ImageDraw.Draw(img))

    f_title = face(lang, 34, bold=True)
    f_sub = face(lang, 19)
    f_step = face(lang, 20, bold=True)
    f_body = face(lang, 16)
    f_mono = face(lang, 16, mono=True)

    d.text((56, 40), s["lc_title"], font=f_title, fill=INK)
    d.text((56, 90), s["lc_sub"], font=f_sub, fill=MUTED)

    y = 152
    box_h = 96
    for idx, (title, api, effect, color, bg) in enumerate(s["lc_rows"]):
        d.ellipse((56, y + 22, 56 + 46, y + 68), fill=color)
        nw, nh = tw(d, str(idx + 1), face(lang, 22, bold=True))
        d.text((56 + 23 - nw / 2, y + 45 - nh / 2 - 3), str(idx + 1),
               font=face(lang, 22, bold=True), fill=BG)

        x = 124
        rrect(d, (x, y, x + 1060, y + box_h - 8), 12, fill=bg, outline=LINE)
        d.text((x + 22, y + 12), title, font=f_step, fill=INK)
        d.text((x + 22, y + 42), api, font=f_mono, fill=color)
        d.text((x + 22, y + 66), effect, font=f_body, fill=MUTED)

        if idx < len(s["lc_rows"]) - 1:
            cy = y + box_h - 8
            d.line((79, cy, 79, cy + 12), fill=LINE, width=2)
        y += box_h

    rrect(d, (56, y + 14, 1184, y + 108), 12, fill=PANEL, outline=LINE)
    yy = y + 32
    for line in s["lc_key"]:
        d.text((80, yy), line, font=face(lang, 17), fill=INK)
        yy += 30

    report(d, lang, "lifecycle")
    out = os.path.join(OUT, lang, "lifecycle.png")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    img.save(out)
    print("wrote", out)


if __name__ == "__main__":
    for lang in ("zh", "en"):
        overview(lang)
        hover_card(lang)
        lifecycle(lang)
    print("done")