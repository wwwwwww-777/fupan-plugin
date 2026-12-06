
# -*- coding: utf-8 -*-
"""fupan 参赛展示 PPT 生成器（10 页，16:9）。"""
import os, sys, json
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.enum.shapes import MSO_SHAPE
from pptx.oxml.ns import qn
from PIL import ImageFont

OUT_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(OUT_DIR)
PPTX = os.path.join(ROOT, "复盘fupan-作品展示.pptx")

# ---------- design tokens ----------
INK    = RGBColor(0x11, 0x18, 0x1E)
BODY   = RGBColor(0x3D, 0x48, 0x54)
MUTED  = RGBColor(0x84, 0x8F, 0x9B)
FAINT  = RGBColor(0xB4, 0xBC, 0xC5)
LINE   = RGBColor(0xE2, 0xE6, 0xEA)
SOFT   = RGBColor(0xF5, 0xF6, 0xF7)
ACCENT = RGBColor(0x0E, 0x5C, 0x5A)
ACCENT_L = RGBColor(0xE8, 0xF1, 0xF0)
WARM   = RGBColor(0xA8, 0x53, 0x1F)
WHITE  = RGBColor(0xFF, 0xFF, 0xFF)

F_CN = "Microsoft YaHei"
F_MONO = "Consolas"
W, H = 13.333, 7.5
M = 0.85
CW = W - 2 * M

CHECKS = []   # (slide_no, label, x, y, w, h, [(text, size, font, line_spacing)])

prs = Presentation()
prs.slide_width = Inches(W)
prs.slide_height = Inches(H)
BLANK = prs.slide_layouts[6]
TOTAL = 10


def slide():
    s = prs.slides.add_slide(BLANK)
    bg = s.background.fill
    bg.solid()
    bg.fore_color.rgb = WHITE
    return s


def _fontfile(name):
    return "C:/Windows/Fonts/msyh.ttc" if name == F_CN else "C:/Windows/Fonts/consola.ttf"


def style_run(run, size, color, bold=False, font=F_CN, spc=None, italic=False):
    f = run.font
    f.size = Pt(size)
    f.bold = bold
    f.italic = italic
    f.name = font
    f.color.rgb = color
    rPr = run._r.get_or_add_rPr()
    for tag in ("a:ea", "a:cs"):
        el = rPr.find(qn(tag))
        if el is None:
            el = rPr.makeelement(qn(tag), {})
            rPr.append(el)
        el.set("typeface", font)
    rPr.set("lang", "zh-CN")
    rPr.set("altLang", "en-US")
    if spc is not None:
        rPr.set("spc", str(int(spc * 100)))


def textbox(s, x, y, w, h, paras, anchor=MSO_ANCHOR.TOP, margins=(0, 0, 0, 0),
            check=True, label=""):
    """paras: list of dict(text|runs, size, color, bold, font, line, space_before, space_after, align, spc)"""
    tb = s.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = anchor
    tf.margin_left, tf.margin_right, tf.margin_top, tf.margin_bottom = [Inches(v) for v in margins]
    tf.auto_size = None
    for i, p in enumerate(paras):
        para = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        para.alignment = p.get("align", PP_ALIGN.LEFT)
        para.line_spacing = p.get("line", 1.35)
        if p.get("space_before"):
            para.space_before = Pt(p["space_before"])
        if p.get("space_after"):
            para.space_after = Pt(p["space_after"])
        runs = p.get("runs") or [dict(text=p.get("text", ""), **{k: v for k, v in p.items()
                                      if k in ("size", "color", "bold", "font", "spc", "italic")})]
        for r in runs:
            run = para.add_run()
            run.text = r.get("text", "")
            style_run(run, r.get("size", p.get("size", 12)), r.get("color", p.get("color", BODY)),
                      r.get("bold", p.get("bold", False)), r.get("font", p.get("font", F_CN)),
                      r.get("spc", p.get("spc")), r.get("italic", False))
    if check:
        CHECKS.append((len(prs.slides.__iter__.__self__._sldIdLst), label or paras[0].get("text", "")[:14],
                       x, y, w, h, [(p.get("text") or "".join(r.get("text", "") for r in (p.get("runs") or [])),
                                     p.get("size", 12), p.get("font", F_CN), p.get("line", 1.35)) for p in paras]))
    return tb


def rect(s, x, y, w, h, fill=None, line=None, lw=0.75, radius=None, shape=None):
    if shape is None:
        shape = MSO_SHAPE.ROUNDED_RECTANGLE if radius else MSO_SHAPE.RECTANGLE
    sh = s.shapes.add_shape(shape, Inches(x), Inches(y), Inches(w), Inches(h))
    if radius:
        try:
            sh.adjustments[0] = radius
        except Exception:
            pass
    if fill is None:
        sh.fill.background()
    else:
        sh.fill.solid()
        sh.fill.fore_color.rgb = fill
    if line is None:
        sh.line.fill.background()
    else:
        sh.line.color.rgb = line
        sh.line.width = Pt(lw)
    sh.shadow.inherit = False
    sh.text_frame.text = ""
    return sh


def hline(s, x, y, w, color=LINE, pt=0.75):
    c = s.shapes.add_connector(1, Inches(x), Inches(y), Inches(x + w), Inches(y))
    c.line.color.rgb = color
    c.line.width = Pt(pt)


def eyebrow(s, no, text):
    textbox(s, M, 0.56, CW, 0.3, [dict(
        runs=[dict(text=no + "  ", size=10, bold=True, color=ACCENT, spc=1.2),
              dict(text=text, size=10, bold=True, color=MUTED, spc=1.6)])], check=False)


def title(s, text, sub=None, subw=None):
    textbox(s, M, 0.86, CW, 0.62, [dict(text=text, size=29, bold=True, color=INK, line=1.15)],
            check=False)
    hline(s, M, 1.66, CW, LINE, 0.75)
    if sub:
        textbox(s, M, 1.78, subw or CW, 0.34, [dict(text=sub, size=12.5, color=MUTED, line=1.3)])


def footnote(s, no, note=None):
    if note:
        textbox(s, M, 6.47, CW - 1.1, 0.26, [dict(text=note, size=8.5, color=FAINT, line=1.3)], check=False)
    textbox(s, W - M - 0.9, 6.78, 0.9, 0.3, [dict(text=f"{no:02d} / {TOTAL}", size=9, color=FAINT,
            align=PP_ALIGN.RIGHT)], check=False)
    textbox(s, M, 6.78, 3.4, 0.3, [dict(text="复盘 fupan · DeepSeek Harness 插件", size=9, color=FAINT)],
            check=False)


def kpi(s, x, y, w, num, unit, label, size=40):
    textbox(s, x, y, w, size / 66.0, [dict(
        runs=[dict(text=num, size=size, bold=True, color=INK),
              dict(text=(" " + unit) if unit else "", size=12, bold=True, color=ACCENT, spc=0.4)], line=1.0)],
        check=False)
    textbox(s, x, y + size / 72.0 + 0.06, w, 0.3, [dict(text=label, size=10.5, color=MUTED, line=1.3)],
            check=False)


# ============================================================ 01 封面
s = slide()
rect(s, 0, 0, W, 0.16, fill=ACCENT)
textbox(s, M, 0.95, CW, 0.3, [dict(runs=[
    dict(text="DEEPSEEK HARNESS 插件", size=10, bold=True, color=ACCENT, spc=2.2),
    dict(text="    本机运行 · 零依赖 · 数据不出机器", size=10, color=MUTED, spc=0.6)])], check=False)
textbox(s, M, 2.10, CW, 1.15, [dict(runs=[
    dict(text="复盘", size=62, bold=True, color=INK),
    dict(text="  fupan", size=30, bold=True, color=ACCENT)])], check=False)
hline(s, M, 3.34, CW, LINE, 0.75)
textbox(s, M, 3.62, 10.6, 0.62, [dict(text="让 AI 的每一次交付，留下一份可复核的讲解", size=24,
        color=INK, line=1.3)], check=False)
textbox(s, M, 4.34, 10.8, 0.72, [dict(text="AI 干完活，过程常常只剩一句「搞定了」。fupan 在交付发生的同一分钟，把它写成四问讲解："
        "是什么、怎么工作、为什么这样设计、怎么验证——存档、可查、每天汇总。", size=12.5, color=BODY, line=1.65)],
        check=True, label="cover-lead")
stats = [("155", "份真实复盘在档"), ("35", "个真实交付日"), ("80.6", "平均质量分 / 100"), ("0", "第三方依赖")]
x = M
for i, (n, lab) in enumerate(stats):
    kpi(s, x + i * 2.92, 5.36, 2.7, n, "", lab, size=32)
    if i:
        rect(s, x + i * 2.92 - 0.28, 5.42, 0.006, 0.52, fill=LINE)
footnote(s, 1, "单件作品 · 独立开发 · 2026-11 ~ 2026-12 · v0.17.0")


# ============================================================ 02 使用场景
s = slide()
eyebrow(s, "01", "使用场景")
title(s, "结果留下了，过程蒸发了")
cards = [
 ("01", "三天后想不起为什么",
  "当时那个报错长什么样、试错了几条路、为什么最后选这一条——都随对话窗口一起蒸发。再遇到同类问题，只能从头再走一遍弯路。"),
 ("02", "换个人就接不动",
  "推理链断在聊天记录里。交接的人拿到的是结果，看不见权衡；于是重做，或者照着错的那条继续。"),
 ("03", "复盘写成感想",
  "「这次学到了什么」没有证据可引，只能写成正确的空话。分数、评语、周报都不缺，缺的是当时那一刻的判断。"),
]
cw3 = (CW - 0.9) / 3
for i, (no, head, body) in enumerate(cards):
    x = M + i * (cw3 + 0.45)
    hline(s, x, 2.12, cw3, INK, 1.1)
    textbox(s, x, 2.28, cw3, 0.26, [dict(text=no, size=10.5, bold=True, color=ACCENT, spc=1.4)], check=False)
    textbox(s, x, 2.58, cw3, 0.36, [dict(text=head, size=16, bold=True, color=INK, line=1.3)])
    textbox(s, x, 3.06, cw3, 1.9, [dict(text=body, size=12, color=BODY, line=1.78)])

textbox(s, M, 4.46, CW, 0.34, [dict(text="所以真正缺的，不是又一个总结工具，而是「写的那一刻」——以及让模型非写不可的那条纪律。",
        size=14, color=INK)], check=False)
rect(s, M, 5.32, CW, 1.04, fill=SOFT)
rect(s, M, 5.32, 0.05, 1.04, fill=ACCENT)
textbox(s, M + 0.34, 5.48, CW - 0.7, 0.74, [dict(runs=[
    dict(text="我自己的账：", size=12, bold=True, color=INK),
    dict(text="155 份档案里，111 份是从会话日志里事后捞回来的。当场不写，就只剩捞——而且得有人记着去捞。", size=12, color=BODY)],
    line=1.55)], check=True, label="s2-band")
footnote(s, 2)

# ============================================================ 03 作品全貌
s = slide()
eyebrow(s, "02", "作品是什么")
title(s, "一次交付，一条完整的链路", "交付完成的同一分钟写出讲解，一处存储，三个出口。")
textbox(s, M, 2.34, 4.5, 0.62, [dict(text="AI 每完成一次交付，当场写一份结构化讲解并存档；本对话面板实时可见，每天 21:00 汇总成日报。",
        size=12.5, color=INK, line=1.62)], check=True, label="s3-lead")
bullets = [("当场生成", "由当事模型在上下文最热的时候写，不靠事后回忆"),
           ("当场校验", "篇幅预算 / 凭据 / 反套话——超了只告警，绝不吞稿"),
           ("当场入档", "一份交付一个文件，数据全在本机，可选同步私有仓库")]
for i, (h, b) in enumerate(bullets):
    y = 3.30 + i * 0.86
    rect(s, M + 0.02, y + 0.10, 0.05, 0.05, fill=ACCENT)
    textbox(s, M + 0.22, y, 4.2, 0.26, [dict(text=h, size=12, bold=True, color=INK)], check=False)
    textbox(s, M + 0.22, y + 0.27, 4.2, 0.46, [dict(text=b, size=10.5, color=MUTED, line=1.5)], check=True, label="s3-b%d" % i)

# 右侧链路
dx, dw = 6.15, 6.33
nodes = [
 ("① 交付完成", "对话里修好一个 bug、交付一个模块、给出一个结论"),
 ("② save_report · MCP 工具", "校验格式与预算、算质量分、幂等落盘、回带当前版本"),
 ("③ 本地档案 ~/.dsh-fupan/reports/", "一份交付一个 JSON；字节即证据，老文件只读兼容"),
 ("④ 三个出口", "本对话面板（实时）· 21:00 飞书日报 · 私有 Git 同步"),
]
for i, (h, b) in enumerate(nodes):
    y = 2.26 + i * 1.01
    fill = ACCENT_L if i in (1, 3) else SOFT
    edg = ACCENT if i in (1, 3) else None
    rect(s, dx, y, dw, 0.82, fill=fill, line=edg, lw=1.0, radius=0.06)
    textbox(s, dx + 0.24, y + 0.13, dw - 0.5, 0.26, [dict(text=h, size=11.5, bold=True, color=INK)], check=False)
    textbox(s, dx + 0.24, y + 0.41, dw - 0.5, 0.36, [dict(text=b, size=9.5, color=BODY, line=1.4)], check=False)
    if i < 3:
        ar = s.shapes.add_shape(MSO_SHAPE.DOWN_ARROW, Inches(dx + dw / 2 - 0.055), Inches(y + 0.85), Inches(0.11), Inches(0.15))
        ar.fill.solid(); ar.fill.fore_color.rgb = FAINT; ar.line.fill.background(); ar.shadow.inherit = False
textbox(s, M, 6.36, CW, 0.3, [dict(text="形态：1 个 MCP server + 1 个浏览器面板 + 1 组运维 CLI；零 npm 依赖，安装只需 dsh plugin add。",
        size=9.5, color=MUTED)], check=False)
footnote(s, 3)

# ============================================================ 04 四问
s = slide()
eyebrow(s, "03", "核心功能 · 文体")
title(s, "四问：把一次交付讲成能被验收的样子", "讲的对象是交付物本身，不是「我做了什么」的流水账。", subw=6.3)
qs = [("是什么", "≤120 字", "一句话说清交付物 + 用户从哪里看到它"),
      ("怎么工作", "≤180 字", "跟着一次真实使用从头走到尾，术语即用即释"),
      ("为什么这样设计", "≤260 字", "每个选择写成「选 X（没选 Y）——因为 Z」"),
      ("怎么验证", "≤120 字", "一个最硬的证据：命令 + 它印出来的数字")]
for i, (q, budget, desc) in enumerate(qs):
    y = 2.28 + i * 1.03
    hline(s, M, y, 6.35, LINE, 0.5)
    textbox(s, M, y + 0.13, 1.75, 0.3, [dict(text=q, size=13.5, bold=True, color=INK)], check=False)
    textbox(s, M + 1.78, y + 0.17, 0.95, 0.26, [dict(text=budget, size=8.5, color=ACCENT, bold=True, spc=0.2)], check=False)
    textbox(s, M + 2.62, y + 0.12, 3.95, 0.78, [dict(text=desc, size=10.5, color=BODY, line=1.6)], check=True, label="s4-%d" % i)

rect(s, 7.55, 1.92, 4.93, 3.72, fill=SOFT)
rect(s, 7.55, 1.92, 0.05, 3.72, fill=ACCENT)
textbox(s, 7.85, 2.12, 4.35, 0.3, [dict(runs=[dict(text="真实片段", size=9, bold=True, color=ACCENT, spc=1.6),
        dict(text="  · 2026-11-27 · v0.6", size=9, color=MUTED)])], check=False)
textbox(s, 7.85, 2.48, 4.35, 3.9, [
    dict(text="为什么这样设计", size=11, bold=True, color=INK, space_after=6),
    dict(text="选「只告警不拒绝」而不是硬拦截——报告被吞掉时，模型和用户都不知道丢了什么；告警在同一次会话里就看得见「写多了」，下一份自然会收。",
         size=10, color=BODY, line=1.62, space_after=8),
    dict(text="选存量零迁移而不是回填 124 份旧报告——那都是真实用户数据，重写等于改写证据。",
         size=10, color=BODY, line=1.62, space_after=8),
    dict(text="选日报分层而不是继续加长模板——13 件的日子 96 行没人读。", size=10, color=BODY, line=1.62),
], check=True, label="s4-quote")
textbox(s, 7.85, 5.02, 4.35, 0.4, [dict(text="—— 摘自 reports/2026-11/ 下的真实报告，原文未改", size=8.5, color=MUTED)], check=False)
textbox(s, M, 6.30, CW, 0.3, [dict(text="超预算不拒稿，只回一条告警——约束的目的是让模型当场删减，而不是让工具吞掉内容。",
        size=9.5, color=MUTED)], check=False)
footnote(s, 4)



# ============================================================ 05 pivot / insight
s = slide()
eyebrow(s, "04", "核心功能 · 核心字段")
title(s, "判断是怎么被证据改过来的，比结论更值钱", "四问讲的是成品；真正能拿走的是认知更新那一刻。", subw=4.3)
steps = [("原以为 X", "你当时真的相信的那个判断"),
         ("看到 Y", "一条证据：数字、报错、实测输出"),
         ("于是 Z", "据此改掉的方案")]
for i, (h, b) in enumerate(steps):
    y = 2.20 + i * 0.98
    rect(s, M, y, 4.05, 0.78, fill=(ACCENT_L if i == 1 else SOFT), radius=0.06,
         line=(ACCENT if i == 1 else None), lw=1.0)
    textbox(s, M + 0.22, y + 0.10, 3.6, 0.26, [dict(text=h, size=12, bold=True, color=INK)], check=False)
    textbox(s, M + 0.22, y + 0.38, 3.6, 0.3, [dict(text=b, size=9.5, color=BODY)], check=False)
    if i < 2:
        ar = s.shapes.add_shape(MSO_SHAPE.DOWN_ARROW, Inches(M + 1.94), Inches(y + 0.79), Inches(0.12), Inches(0.17))
        ar.fill.solid(); ar.fill.fore_color.rgb = FAINT; ar.line.fill.background(); ar.shadow.inherit = False
textbox(s, M, 5.20, 4.05, 0.62, [dict(text="写不出 Y 的只能算感想——规则是硬的：满分 25 分，没有证据只给 10 分。",
        size=10, color=MUTED, line=1.55)], check=True, label="s5-note")

rect(s, 5.35, 1.92, 7.13, 3.34, fill=SOFT)
rect(s, 5.35, 1.92, 0.05, 3.34, fill=ACCENT)
textbox(s, 5.63, 2.10, 6.6, 3.0, [
    dict(text="真实样本 · 100 分 ·「云端日报接线：关机也发得出」", size=9, bold=True, color=ACCENT, spc=0.6, space_after=10),
    dict(text="原以为 GitHub 四槽 schedule 写满就准点了，实测 11-28 / 11-29 两天分别迟到 3.5 和 4.5 小时，于是把准点性外包给 cron-job.org 外部触发。",
         size=10, color=BODY, line=1.62, space_after=9),
    dict(text="原以为 git push 超时是网络慢，实际是没凭据时 git 在等 stdin 用户名一直等到超时，于是注入 token header 并关掉交互提示。",
         size=10, color=BODY, line=1.62),
], check=True, label="s5-quote")
hline(s, 5.63, 4.86, 6.55, LINE, 0.5)
textbox(s, 5.63, 4.96, 6.55, 0.6, [dict(text="两条 pivot 的证据都可复核：11-28 / 11-29 的迟到时长，与「等 stdin 直到超时」的实际报错。",
        size=8.5, color=MUTED, line=1.5)], check=False)
textbox(s, 5.35, 5.40, 7.13, 0.3, [dict(text="可带走的一句（≤40 字，换一个项目还成立）", size=9, bold=True, color=ACCENT, spc=0.6)], check=False)
textbox(s, 5.35, 5.70, 7.13, 0.62, [dict(text="「定时器只是尽力而为：准点性交给外部主发，内置 schedule 只做兜底」",
        size=13.5, color=INK, line=1.5)], check=True, label="s5-insight")
footnote(s, 5, "这两个字段合计 45 分——形式合规再也拿不到高分。")

# ============================================================ 06 质量分
s = slide()
eyebrow(s, "05", "核心功能 · 度量与反馈")
title(s, "没有度量，就没人知道哪份好、哪份差", "保存时当场算分，八维 100 分——只判可读与可复核，不判观点。", subw=5.5)
dims = [("判断转折", 25), ("可带走的一句", 20), ("凭据", 15), ("结构", 10),
        ("一句话结论", 10), ("why 格式", 10), ("篇幅预算", 5), ("反套话", 5)]
bx, bw = M, 4.75
for i, (name, sc) in enumerate(dims):
    y = 2.18 + i * 0.485
    textbox(s, bx, y - 0.03, 2.0, 0.24, [dict(text=name, size=10, color=BODY)], check=False)
    rect(s, bx + 2.02, y + 0.045, 1.55, 0.115, fill=SOFT)
    rect(s, bx + 2.02, y + 0.045, 1.55 * sc / 25.0, 0.115, fill=(ACCENT if sc >= 20 else RGBColor(0x9A,0xAF,0xAD)))
    textbox(s, bx + 3.66, y - 0.03, 0.6, 0.24, [dict(text=str(sc), size=10, bold=True, color=INK)], check=False)
textbox(s, bx, 6.12, 4.9, 0.3, [dict(text="规则写在一张表里（server/rules.js），判分与告警同源，不会漂移。", size=9, color=MUTED)], check=False)

# 直方图
gx, gy, gw, gh = 6.55, 2.20, 5.9, 2.55
buckets = [("<40", 9), ("40-59", 15), ("60-79", 25), ("80-89", 58), ("90+", 48)]
maxv = 58
textbox(s, gx, 1.88, gw, 0.26, [dict(text="155 份真实档案的质量分分布", size=9.5, bold=True, color=MUTED)], check=False)
hline(s, gx, gy + gh, gw, LINE, 0.75)
slot = gw / len(buckets)
for i, (lab, v) in enumerate(buckets):
    hgt = gh * v / maxv
    cx = gx + slot * i + slot * 0.18
    wbar = slot * 0.52
    col = ACCENT if v >= 48 else (RGBColor(0x6E,0x8F,0x8C) if v >= 25 else RGBColor(0xC7,0xCE,0xD4))
    rect(s, cx, gy + gh - hgt, wbar, hgt, fill=col)
    textbox(s, cx - 0.2, gy + gh - hgt - 0.28, wbar + 0.4, 0.24, [dict(text=str(v), size=10, bold=True, color=INK,
            align=PP_ALIGN.CENTER)], check=False)
    textbox(s, cx - 0.2, gy + gh + 0.09, wbar + 0.4, 0.24, [dict(text=lab, size=9.5, color=MUTED, align=PP_ALIGN.CENTER)], check=False)

textbox(s, gx, 5.36, gw, 0.26, [dict(text="v0.11 第一次体检（135 份）", size=9, bold=True, color=WARM, spc=0.8)], check=False)
textbox(s, gx, 5.58, gw, 0.5, [dict(text="92% 没有一句话结论 · why 段合规只有 1% · 70 份声称「验证通过」却没有凭据",
        size=10, color=BODY, line=1.5)], check=True, label="s6-base")
textbox(s, gx, 6.06, gw, 0.26, [dict(runs=[dict(text="现在  ", size=9, bold=True, color=ACCENT, spc=0.8),
        dict(text="均分 80.6 · 90 分以上 48 份 · 打回理由会在下次保存时回带", size=10, color=INK)])], check=False)
footnote(s, 6, "reject_report：读者把「等于没说」记下来，用读者反馈修生成标准——不改内容，只挂标记。")

# ============================================================ 07 可靠性
s = slide()
eyebrow(s, "06", "核心功能 · 它坏了会怎样")
title(s, "一天的日报，四层链路接力发出", "「21 点关机也准时收到」不是本地计划任务能做到的——所以让准点与兜底分工。")
layers = [("①", "外部触发器", "cron-job.org 每天 21:00 POST workflow_dispatch", "电脑关机也发", "分钟级"),
          ("②", "云端兜底", "GitHub Actions schedule 四槽（21:00 / 21:20 / 21:45 / 22:30）", "① 挂了时", "可能迟到几小时"),
          ("③", "本地兜底", "计划任务：错过开机补跑、用电池也跑、30 分钟上限", "云端不通时", "开机后补"),
          ("④", "去重", "发前查群内当日卡片 + pushed 账本", "永远", "只发一条")]
for i, (no, name, how, cond, sla) in enumerate(layers):
    y = 2.16 + i * 0.95
    hline(s, M, y, 7.7, LINE, 0.5)
    textbox(s, M, y + 0.20, 0.4, 0.3, [dict(text=no, size=13, bold=True, color=ACCENT)], check=False)
    textbox(s, M + 0.42, y + 0.18, 1.5, 0.28, [dict(text=name, size=12, bold=True, color=INK)], check=False)
    textbox(s, M + 2.0, y + 0.20, 3.6, 0.6, [dict(text=how, size=9.5, color=BODY, line=1.45)], check=True, label="s7-how%d" % i)
    textbox(s, M + 5.75, y + 0.20, 1.95, 0.28, [dict(text=sla, size=9.5, color=(ACCENT if i in (0, 3) else MUTED), bold=(i in (0, 3)))], check=False)

rect(s, 8.75, 1.94, 3.73, 4.42, fill=SOFT)
textbox(s, 9.0, 2.10, 3.2, 0.28, [dict(text="它坏了会怎样", size=10, bold=True, color=INK, spc=1.0)], check=False)
risks = [("进程不断", "全仓两层捕获 uncaughtException / unhandledRejection，写 errors.log 后继续服务"),
         ("保存不丢", "同步失败只写状态与 stderr，报告照旧算成功；30s→2m→10m→1h 退避自愈"),
         ("口径不飘", "哪一天、几点，全系统只有一个答案：Asia/Shanghai"),
         ("能自检", "GET /fupan-panel/health 一条回答版本 / 份数 / 待推送 / 同步状态")]
for i, (h, b) in enumerate(risks):
    y = 2.46 + i * 0.98
    textbox(s, 9.0, y, 3.2, 0.26, [dict(text=h, size=10.5, bold=True, color=ACCENT)], check=False)
    textbox(s, 9.0, y + 0.26, 3.2, 0.62, [dict(text=b, size=9, color=BODY, line=1.45)], check=True, label="s7-r%d" % i)
textbox(s, M, 6.24, 7.6, 0.3, [dict(text="实测：GitHub 自带 schedule 迟到 3.5~4.5 小时（11-26 ~ 12-03 只有 1 天落在 21:00）。v0.17 加时间闸门，准点归还主发，迟到槽照常兜底。",
        size=9, color=MUTED)], check=False)
footnote(s, 7)



# ============================================================ 08 运行效果
s = slide()
eyebrow(s, "07", "运行效果")
title(s, "92 天，155 份，平均 80.6 分", "下列数字全部来自本机正在运行的实例，不是演示数据。")
for i, (n, unit, lab) in enumerate([("155", "份", "在档复盘（一份交付一个文件）"),
                                   ("35", "天", "有交付的真实工作日"),
                                   ("80.6", "分", "质量分均值 / 中位数 88"),
                                   ("416", "条", "自动化断言 / 11 条测试缝")]):
    kpi(s, M + i * 2.92, 2.06, 2.7, n, unit, lab, size=34)

rect(s, M, 3.52, 6.05, 2.72, fill=RGBColor(0xF7, 0xF8, 0xF9), line=LINE, lw=0.75, radius=0.03)
textbox(s, M + 0.28, 3.68, 5.5, 0.26, [dict(runs=[dict(text="GET /fupan-panel/health", size=9, bold=True, color=ACCENT, font=F_MONO, spc=0.4),
        dict(text="   一条请求回答「这台机器通不通」", size=9, color=MUTED)])], check=False)
textbox(s, M + 0.28, 4.02, 5.5, 2.0, [dict(text='{\n  "ok": true,   "version": "0.17.0",   "schema": 2,\n  "node": "v24.18.0",   "platform": "win32",\n  "reports": 155,   "days": 35,   "skipped": 0,\n  "delivery": {\n    "sync":  {"ok": true, "pushed": true, "committed": true},\n    "cloud": true,  "catchUpDays": 3\n  }\n}',
        size=9, color=INK, font=F_MONO, line=1.5)], check=True, label="s8-json")

rect(s, 7.2, 3.52, 5.28, 2.72, fill=SOFT)
textbox(s, 7.46, 3.68, 4.8, 0.26, [dict(runs=[dict(text="复盘日报 2026-11-25 · 13 件交付", size=9, bold=True, color=ACCENT, spc=0.4),
        dict(text="  飞书卡片", size=9, color=MUTED)])], check=False)
digest = [("▍今日概览", "承重分布：为什么这样设计 12 件 · 时间跨度 10:35 – 14:41"),
          ("▍今日方法", "复用现有通道：7（编号对应下面的交付）"),
          ("▍交付明细", "1. 14:41 核对嵌入式实验报告与代码，并完成课程作业提交"),
          ("▍关键选择", "1. 注释整理硬约束：剥注释后代码逐字符一致，故不顺手重构")]
for i, (h, b) in enumerate(digest):
    y = 4.02 + i * 0.52
    textbox(s, 7.46, y, 1.35, 0.24, [dict(text=h, size=9, bold=True, color=INK)], check=False)
    textbox(s, 8.86, y, 3.4, 0.5, [dict(text=b, size=8.5, color=BODY, line=1.4)], check=True, label="s8-d%d" % i)
textbox(s, 7.46, 6.06, 4.8, 0.24, [dict(text="13 件：6335 字符 → 1667 字符（-74%）", size=9, bold=True, color=ACCENT)], check=False)
textbox(s, M, 6.36, CW, 0.3, [dict(text=r"口径：数据目录 D:\dsh-fupan-data，35 天 = 2026-09-03 ~ 12-03；报告质量分由 server/rules.js 八维规则当场计算。",
        size=8.5, color=MUTED)], check=False)
footnote(s, 8)

# ============================================================ 09 AI 使用方式
s = slide()
eyebrow(s, "08", "AI 使用方式")
title(s, "这个工具是被 AI 写出来的，也被 AI 用来写自己", "全程在 DeepSeek Harness 里与模型协作：我定规格与验收，它出实现与复盘。")
cols = [("我怎么指挥它", ACCENT, [
            "先写规格再写代码：3 份 spec + 23 张工单 + 8 篇 ADR，先定「坏的时候怎样」再动手",
            "让我看不懂的地方变成工具：它自己读会话日志，判定哪些交付漏了复盘",
            "把写作规范写进工具描述——模型调用 save_report 时读到的就是纪律"]),
        ("我怎么防它", RGBColor(0x6E,0x8F,0x8C), [
            "416 条断言当刹车，CI 在 ubuntu / windows × node 18 / 20 / 22 六个组合上跑",
            "服务端只判「能不能读、可不可复核」，绝不判观点对不对",
            "不合格的输出用 reject_report 打回，理由会回带给下一次生成"]),
        ("它怎么记录自己", WARM, [
            "这个插件的每一版，都由它自己写成复盘存进同一个档案",
            "111 份存量是它按日志逐会话判定后回捞的（带出处，文体与当场稿分开）",
            "同一份报告可从 gbrain 记忆库被任意会话检索，用于自我引用"])]
cw3 = (CW - 0.9) / 3
for i, (head, col, items) in enumerate(cols):
    x = M + i * (cw3 + 0.45)
    hline(s, x, 2.10, cw3, col, 1.4)
    textbox(s, x, 2.24, cw3, 0.3, [dict(text=head, size=13, bold=True, color=INK)], check=False)
    for j, it in enumerate(items):
        y = 2.72 + j * 1.16
        textbox(s, x, y, 0.22, 0.24, [dict(text="·", size=14, bold=True, color=col)], check=False)
        textbox(s, x + 0.2, y, cw3 - 0.24, 1.0, [dict(text=it, size=10, color=BODY, line=1.62)], check=True, label="s9-%d-%d" % (i, j))

rect(s, M, 5.98, CW, 0.72, fill=SOFT)
textbox(s, M + 0.3, 6.10, CW - 0.6, 0.54, [dict(runs=[
    dict(text="留下的判断  ", size=9, bold=True, color=ACCENT, spc=1.0),
    dict(text="「不确定就说出来」——模型对自己没验证过的结论，只能写「待验证」；这条纪律后来成了整个工具的地基。", size=10.5, color=INK)],
    line=1.5)], check=True, label="s9-band")
footnote(s, 9)

# ============================================================ 10 迭代与贡献
s = slide()
eyebrow(s, "09", "开发迭代 · 个人贡献")
title(s, "11 天，19 个发版，每一版都在修上一版没说清的事")
vers = [("v0.5", "少而准", "日报 6335 → 1667 字符，每份必带一句 60 字结论"),
        ("v0.7", "一次交付一份", "改稿变覆写，不再「改一个字多一条」"),
        ("v0.8", "一份交付一个文件", "存储换底，老日文件只读兼容、惰性拆分"),
        ("v0.11", "质量分", "124 / 135 份缺结论第一次被看见"),
        ("v0.12", "核心字段", "pivot + insight 占 45 分，形式分拿不到高分"),
        ("v0.15", "口径统一", "时区、日期、回填身份三处偏差收口"),
        ("v0.17", "准点闸门", "GitHub 早发被闸门挡住，准点归还主发")]
for i, (v, name, desc) in enumerate(vers):
    y = 1.90 + i * 0.63
    textbox(s, M, y, 0.72, 0.26, [dict(text=v, size=10, bold=True, color=ACCENT, font=F_MONO)], check=False)
    textbox(s, M + 0.78, y - 0.02, 1.55, 0.28, [dict(text=name, size=10.5, bold=True, color=INK)], check=False)
    textbox(s, M + 2.38, y - 0.01, 3.5, 0.30, [dict(text=desc, size=9.5, color=BODY, line=1.35)], check=True, label="s10-v%d" % i)
    hline(s, M, y + 0.47, 5.9, LINE, 0.4)

textbox(s, 6.95, 1.86, 5.5, 0.26, [dict(text="个人贡献", size=10, bold=True, color=ACCENT, spc=1.4)], check=False)
contrib = [("产品判断", "四问文体、八维质量分、pivot / insight 规则、日报三层形态"),
           ("规格与验收", "3 份 spec + 23 张工单 + 416 条断言，逐版打回不合格的实现与输出"),
           ("真实语料", "155 份档案全部来自我自己 35 天的真实工作，不是造出来的样例"),
           ("发布与运维", "CI 六组合矩阵、四层投递、体检脚本、可移植安装与卸载")]
for i, (h, b) in enumerate(contrib):
    y = 2.26 + i * 0.94
    textbox(s, 6.95, y, 5.5, 0.26, [dict(text=h, size=11.5, bold=True, color=INK)], check=False)
    textbox(s, 6.95, y + 0.27, 5.5, 0.6, [dict(text=b, size=10, color=BODY, line=1.5)], check=True, label="s10-c%d" % i)

hline(s, 6.95, 5.78, 5.5, INK, 1.0)
nums = [("60", "次提交"), ("19", "个发版"), ("5k+", "行产品代码"), ("1.9k", "行测试")]
for i, (n, lab) in enumerate(nums):
    textbox(s, 6.95 + i * 1.38, 5.88, 1.3, 0.3, [dict(runs=[dict(text=n, size=15, bold=True, color=INK),
            dict(text=" " + lab, size=8, color=MUTED)])], check=False)
textbox(s, M, 6.40, CW, 0.34, [dict(text="AI 让每个人都能做出东西；fupan 让这些东西连同「当时怎么想出来的」一起留下来。",
        size=12, bold=True, color=ACCENT)], check=False)
footnote(s, 10)

# ============================================================ 演讲者备注
NOTES = ['这是一个给 DeepSeek Harness 写的插件，叫复盘。一句话：AI 每次干完活，当场留下它是怎么干成的。十页讲五件事：为什么做、是什么、怎么用、跑得怎样、我怎么和 AI 一起把它做出来。', '先说场景：三天后你想不起当时的报错；换个人接手推理链就断了；让你写复盘，只能写成正确的空话。底下这行是我自己的账——155 份里有 111 份是事后从会话日志里捞回来的。当场不写，就只剩捞。', '所以我把「写的那一刻」产品化：完成一次交付就调用 save_report 写一份四问讲解，落到本地一个 JSON，再走三个出口——本对话面板、每天 21 点的飞书日报、可选同步私有仓库。零依赖，数据不出本机。', '四问：是什么、怎么工作、为什么这样设计、怎么验证。每问有字数预算，讲的是交付物本身而不是流水账。右边是真实原文，注意 why 段必须写成「选了 X、没选 Y、为什么」。', '四问讲的是成品；真正值钱的是判断怎么被证据改过来的。原以为 X、看到 Y、于是 Z，两条 pivot 都带可复核的证据；再加一句四十字以内、换个项目仍然成立的 insight。两个字段合计 45 分。', '没有度量就没人知道好坏。保存时当场算八维 100 分，只判可读与可复核，不判观点对不对。第一次体检就是 92% 没有一句话结论、why 合规只有 1%。现在 155 份均分 80.6，九十分以上 48 份；读者不满意还能打回，理由会回带给下一次生成。', '最难的不是写，是可靠。一天的日报由四层接力：外部触发器保证准点、GitHub 兜底、本机开机补、群内去重只发一条。坏了会怎样也写死了：进程不崩、保存不丢、口径不飘、一条 health 自检。', '效果全部来自正在跑的实例：155 份、35 个交付日、均分 80.6、416 条断言。左边是面板 health 的真实返回，右边是 11 月 25 号那张日报——13 件交付，6335 字符压到 1667。', 'AI 使用方式是三件事：我怎么指挥它——先写规格再写代码；我怎么防它——416 条断言当刹车；它怎么记录自己——这个插件的每一版都由它自己写成复盘。所以它既是 AI 写的，也是 AI 用来写自己的。', '11 天、19 个发版，每一版都在修上一版没说清的事：v0.5 少而准、v0.7 一次交付一份、v0.11 质量分、v0.12 核心字段、v0.17 准点闸门。我的贡献是产品判断、规格与验收、真实语料、发布运维。谢谢。']
for i, sl in enumerate(prs.slides):
    sl.notes_slide.notes_text_frame.text = NOTES[i]

# ============================================================ 保存
prs.save(PPTX)

# ============================================================ 溢出检查
def wrapped_lines(text, size, font, width_in):
    f = ImageFont.truetype(_fontfile(font), int(size * 4))
    limit = width_in * 72 * 4
    total = 0
    for seg in text.split("\n"):
        if not seg:
            total += 1
            continue
        line = 0
        n = 1
        for ch in seg:
            w = f.getlength(ch)
            if line + w > limit:
                n += 1
                line = w
            else:
                line += w
        total += n
    return total

problems = []
for (no, label, x, y, w, h, paras) in CHECKS:
    need = 0.0
    for (text, size, font, ls) in paras:
        if not text:
            need += (size * 1.35) / 72.0
            continue
        lines = wrapped_lines(text, size, font, w - 0.02)
        need += lines * size * ls / 72.0
    if need > h + 0.02:
        problems.append((no, label, round(need, 2), round(h, 2), round(need - h, 2)))

print("slides:", len(prs.slides.__iter__.__self__._sldIdLst))
print("overflow:", len(problems))
for p in problems:
    print("  slide %s  %-14s need %.2f > box %.2f  (+%.2f)" % p)
print("saved:", PPTX)

