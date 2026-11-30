"""Render the three README illustrations for dsh-better-workplace.

Outputs PNGs into <repo>/assets/. Fonts: Microsoft YaHei (Chinese) + Consolas (code).
"""

import os
from PIL import Image, ImageDraw, ImageFont

REPO = r"D:\APPLICATION\DeepSeek-Hardness\workplace1\dsh-better-workplace"
OUT = os.path.join(REPO, "assets")
os.makedirs(OUT, exist_ok=True)

YAHEI = r"C:\Windows\Fonts\msyh.ttc"
YAHEI_BD = r"C:\Windows\Fonts\msyhbd.ttc"
MONO = r"C:\Windows\Fonts\consola.ttf"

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


def f(path, size):
    return ImageFont.truetype(path, size)


def tw(draw, text, font):
    box = draw.textbbox((0, 0), text, font=font)
    return box[2] - box[0], box[3] - box[1]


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


# ──────────────────────────────────────────────────────────────
# 1. overview.png — before / after
# ──────────────────────────────────────────────────────────────
def overview():
    W, H = 1420, 780
    img = Image.new("RGB", (W, H), BG)
    d = Rec(ImageDraw.Draw(img))

    f_title = f(YAHEI_BD, 40)
    f_sub = f(YAHEI, 20)
    f_head = f(YAHEI_BD, 25)
    f_tag = f(YAHEI, 18)
    f_mono = f(MONO, 19)
    f_monob = f(MONO, 19)

    d.text((60, 44), "dsh-better-workplace", font=f_title, fill=INK)
    d.text((60, 100), "每个对话一个目录，按类型分好；工作区根目录不再堆文件", font=f_sub, fill=MUTED)

    # ---- left: before ----
    lx, ly, lw = 60, 168, 470
    rrect(d, (lx, ly, lx + lw, ly + 540), 16, fill=RED_BG, outline=(243, 205, 205))
    d.text((lx + 24, ly + 20), "之前", font=f_head, fill=RED)
    d.text((lx + 24, ly + 56), "workplace/", font=f(YAHEI, 19), fill=INK)

    files = ["script.py", "output.csv", "data.json", "report.md", "image.png",
             "temp.log", "test.py", "result.txt", "…还有几十个"]
    y = ly + 96
    for i, name in enumerate(files):
        last = i == len(files) - 1
        d.text((lx + 40, y), "├── " if not last else "└── ", font=f_mono, fill=FAINT)
        d.text((lx + 92, y), name, font=f_mono, fill=MUTED if last else INK)
        y += 34

    # ---- arrow ----
    ax = lx + lw + 46
    d.line((ax, ly + 268, ax + 78, ly + 268), fill=(203, 210, 220), width=3)
    d.polygon([(ax + 78, ly + 268), (ax + 62, ly + 259), (ax + 62, ly + 277)], fill=(203, 210, 220))

    # ---- right: after ----
    rx, ry, rw = ax + 150, 168, 640
    rrect(d, (rx, ry, rx + rw, ry + 540), 16, fill=GREEN_BG, outline=(190, 228, 213))
    d.text((rx + 24, ry + 20), "之后", font=f_head, fill=GREEN)
    d.text((rx + 24, ry + 56), "workplace/", font=f(YAHEI, 19), fill=INK)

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
    y = ry + 96
    for depth, name, color, strong in tree:
        pad = 40 + depth * 34
        d.text((rx + pad, y), "└── ", font=f_mono, fill=FAINT)
        d.text((rx + pad + 52, y), name, font=f(YAHEI_BD, 19) if strong else f_mono, fill=color)
        y += 32

    # annotations for the after tree
    notes = [
        (ry + 96 + 0 * 32, "对话开始于 14:54:30"),
        (ry + 96 + 6 * 32, "对话开始于 15:07:12"),
        (ry + 96 + 9 * 32, "对话开始于 16:11:04"),
        (ry + 96 + 12 * 32, "会话 → 目录映射"),
    ]
    for ny, text in notes:
        w, _ = tw(d, text, f_tag)
        rrect(d, (rx + rw - 26 - w - 20, ny - 3, rx + rw - 26, ny + 27), 8, fill=(255, 255, 255))
        d.text((rx + rw - 26 - w - 10, ny + 1), text, font=f_tag, fill=MUTED)

    # legend
    lgy = 740
    d.text((60, lgy - 10), "目录名 = 第一条消息到达的秒（本地时间 YYYYMMDDHHmmss）", font=f(YAHEI, 19), fill=MUTED)

    report(d, "overview")
    p = os.path.join(OUT, "overview.png")
    img.save(p)
    print("wrote", p)


# ──────────────────────────────────────────────────────────────
# 2. hover-card.png — sidebar hover cards
# ──────────────────────────────────────────────────────────────
def hover_card():
    W, H = 1180, 720
    img = Image.new("RGB", (W, H), (247, 248, 250))
    d = Rec(ImageDraw.Draw(img))

    f_title = f(YAHEI_BD, 36)
    f_sub = f(YAHEI, 19)
    f_card = f(YAHEI_BD, 21)
    f_body = f(YAHEI, 19)
    f_mono = f(MONO, 19)
    f_dot = f(YAHEI, 18)

    d.text((56, 40), "侧栏会话卡片：时间改成绝对时刻", font=f_title, fill=INK)
    d.text((56, 92), "原来显示「3 分钟前」，现在显示与目录名逐位一致的日期时间", font=f_sub, fill=MUTED)

    def card(x, y, w, title, path, stamp, stamp_old, status, status_color, note):
        h = 196
        rrect(d, (x + 6, y + 8, x + w + 6, y + h + 8), 14, fill=(232, 235, 240))
        rrect(d, (x, y, x + w, y + h), 14, fill=BG, outline=(224, 228, 235))
        d.text((x + 22, y + 20), title, font=f_card, fill=INK)
        d.text((x + 22, y + 54), path, font=f_mono, fill=MUTED)

        # old stamp (struck through)
        ow, _ = tw(d, stamp_old, f_body)
        d.text((x + 22, y + 88), stamp_old, font=f_body, fill=FAINT)
        d.line((x + 20, y + 100, x + 22 + ow + 2, y + 100), fill=FAINT, width=2)

        # new stamp
        d.text((x + 22 + ow + 34, y + 88), "→", font=f_body, fill=FAINT)
        d.text((x + 22 + ow + 74, y + 88), stamp, font=f(YAHEI_BD, 19), fill=BLUE)

        # status line
        d.ellipse((x + 24, y + 132, x + 36, y + 144), fill=status_color)
        d.text((x + 46, y + 128), status, font=f_dot, fill=MUTED)

        # note under card
        d.text((x + 4, y + h + 18), note, font=f(YAHEI, 17), fill=MUTED)

    card(56, 152, 500,
         "把爬虫结果整理成表格",
         r"D:\…\workplace1\20261130145430",
         "2026-11-30 14:54:30", "3 分钟前",
         "已完成", GREEN,
         "有目录的对话：与文件夹名 20261130145430 逐位一致")

    card(624, 152, 500,
         "新对话（还没发消息）",
         r"D:\…\workplace1",
         "2026-11-30 16:35:36", "3 天前",
         "空闲", (140, 148, 160),
         "草稿：显示此刻，发第一条消息后即锁定为目录名")

    # footer rule
    rrect(d, (56, 470, 1124, 470 + 130), 12, fill=PANEL, outline=LINE)
    d.text((80, 492), "为什么需要宿主路由", font=f(YAHEI_BD, 20), fill=INK)
    d.text((80, 526), "浏览器侧能读到的 SessionSummary 只有 updatedAt（最后活动时间），没有创建时间；", font=f(YAHEI, 18), fill=MUTED)
    d.text((80, 552), "所以 POST 出 /better-workplace/api/sessions → { sessionId: { dir, at } }，由客户端渲染成", font=f(YAHEI, 18), fill=MUTED)
    d.text((80, 578), "YYYY-MM-DD HH:mm:ss，并只隐藏会话卡片自身那行相对时间（Workspace 卡片不受影响）。", font=f(YAHEI, 18), fill=MUTED)

    d.text((56, 640), "插槽：sidebar.session.row.hover　·　隐藏规则：[class*=\"hoverTime\"] + :has([class*=\"hoverStatus\"])",
           font=f(YAHEI, 17), fill=FAINT)

    report(d, "hover-card")
    p = os.path.join(OUT, "hover-card.png")
    img.save(p)
    print("wrote", p)


# ──────────────────────────────────────────────────────────────
# 3. lifecycle.png — folder lifecycle
# ──────────────────────────────────────────────────────────────
def lifecycle():
    W, H = 1240, 860
    img = Image.new("RGB", (W, H), BG)
    d = Rec(ImageDraw.Draw(img))

    f_title = f(YAHEI_BD, 36)
    f_sub = f(YAHEI, 19)
    f_step = f(YAHEI_BD, 20)
    f_body = f(YAHEI, 17)
    f_mono = f(MONO, 17)

    d.text((56, 40), "目录生命周期：开窗不建目录，第一条消息才建", font=f_title, fill=INK)
    d.text((56, 92), "误开的窗口关掉后不留任何东西；空壳目录只在确认无文件时回收", font=f_sub, fill=MUTED)

    rows = [
        ("1", "新建对话", "session/created → adopt()", "标记为 pending，不建目录；提示写「本会话还没有产出目录」", AMBER, AMBER_BG),
        ("2", "一小时后关闭", "session/disposed", "pending 会话直接放行，磁盘上什么都没有", (140, 148, 160), PANEL),
        ("3", "发第一条消息", "user/message（其 time 即命名时刻）", "mkdir workplace/20261130145430/{docs,src,data,assets,tmp}", GREEN, GREEN_BG),
        ("4", "模型写文件", "tools.guard()", "写根目录拒绝 / 写自己目录放行 / 写别的会话目录拒绝", BLUE, BLUE_BG),
        ("5", "重启后恢复", "systemPrompt.context()", "每轮装配回填 at，卡片时间与目录名一致", BLUE, BLUE_BG),
        ("6", "回收空壳", "adopt / disposed / 装配三处", "只删「仅含空分类目录」的目录，有任一真实文件即保留", RED, RED_BG),
    ]

    y = 156
    box_h = 96
    for idx, (num, title, api, effect, color, bg) in enumerate(rows):
        # number badge
        d.ellipse((56, y + 22, 56 + 46, y + 68), fill=color)
        nw, nh = tw(d, num, f(YAHEI_BD, 22))
        d.text((56 + 23 - nw / 2, y + 45 - nh / 2 - 3), num, font=f(YAHEI_BD, 22), fill=BG)

        # content
        x = 124
        rrect(d, (x, y, x + 1060, y + box_h - 8), 12, fill=bg, outline=LINE)
        d.text((x + 22, y + 12), title, font=f_step, fill=INK)
        d.text((x + 22, y + 42), api, font=f_mono, fill=color)
        d.text((x + 22, y + 66), effect, font=f_body, fill=MUTED)

        if idx < len(rows) - 1:
            cy = y + box_h - 8
            d.line((79, cy, 79, cy + 12), fill=LINE, width=2)
        y += box_h

    # bottom note
    rrect(d, (56, y + 10, 1184, y + 96), 12, fill=PANEL, outline=LINE)
    d.text((80, y + 26), "关键点：目录名取自第一条 user/message 事件自带的 time，不用 header.createdAt ——",
           font=f(YAHEI, 18), fill=INK)
    d.text((80, y + 54), "后者是开窗时刻，窗口放了多久，名字就会偏多久。", font=f(YAHEI, 18), fill=MUTED)

    report(d, "lifecycle")
    p = os.path.join(OUT, "lifecycle.png")
    img.save(p)
    print("wrote", p)


def report(d, name):
    bad = d.overlaps()
    print(f"[{name}] text boxes={len(d.boxes)} overlaps={len(bad)}")
    for a, b, ox, oy in bad[:12]:
        print(f"   ! {a!r} x {b!r} (ox={ox}px oy={oy}px)")


overview()
hover_card()
lifecycle()
print("done")