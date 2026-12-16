"""Generate docs/diagrams/render-optimization-avenues.excalidraw for excal.

Layout: pipeline column on the left (what a frame costs today, measured),
avenue groups to the right (each card names the pipeline stage it attacks),
and a highlighted pick. Text is pre-wrapped so it fits its box without the
editor having to reflow it.
"""
import json
import random
import sys
import textwrap

rng = random.Random(20261215)
FONT = 5  # Excalifont
elements = []


def nid(prefix):
    return f"{prefix}-{rng.randrange(16**8):08x}"


def base(kind, x, y, w, h, **kw):
    el = {
        "id": nid(kind[:3]), "type": kind, "x": x, "y": y, "width": w, "height": h,
        "angle": 0, "strokeColor": kw.get("stroke", "#1e1e1e"),
        "backgroundColor": kw.get("bg", "transparent"), "fillStyle": "solid",
        "strokeWidth": kw.get("sw", 2), "strokeStyle": kw.get("style", "solid"),
        "roughness": 1, "opacity": 100, "groupIds": [], "frameId": None,
        "roundness": kw.get("roundness"), "seed": rng.randrange(1, 2**31),
        "version": 1, "versionNonce": rng.randrange(1, 2**31), "isDeleted": False,
        "boundElements": [], "updated": 1765800000000, "link": None, "locked": False,
    }
    elements.append(el)
    return el


def wrap(text, width, size):
    per_line = max(8, int((width - 24) / (size * 0.56)))
    out = []
    for para in text.split("\n"):
        out.extend(textwrap.wrap(para, per_line) or [""])
    return out


def text_el(x, y, w, lines, size, color="#1e1e1e", align="center", container=None):
    h = round(len(lines) * size * 1.25)
    t = base("text", x, y, w, h, stroke=color)
    t.update({
        "text": "\n".join(lines), "originalText": "\n".join(lines), "fontSize": size,
        "fontFamily": FONT, "textAlign": align, "verticalAlign": "middle",
        "containerId": container["id"] if container else None, "autoResize": True,
        "lineHeight": 1.25,
    })
    if container:
        container["boundElements"].append({"type": "text", "id": t["id"]})
    return t


def card(x, y, w, body, size=18, bg="#ffffff", stroke="#1e1e1e", sw=2, min_h=0):
    lines = wrap(body, w, size)
    th = round(len(lines) * size * 1.25)
    h = max(min_h, th + 32)
    box = base("rectangle", x, y, w, h, bg=bg, stroke=stroke, sw=sw, roundness={"type": 3})
    text_el(x + 12, y + (h - th) / 2, w - 24, lines, size, container=box)
    return box


def label(x, y, w, body, size=20, color="#1e1e1e", align="left"):
    return text_el(x, y, w, wrap(body, w, size), size, color=color, align=align)


def arrow(a, b, color="#1e1e1e", style="solid", side=("right", "left")):
    def anchor(el, s):
        cx, cy = el["x"] + el["width"] / 2, el["y"] + el["height"] / 2
        return {"right": (el["x"] + el["width"] + 6, cy), "left": (el["x"] - 6, cy),
                "top": (cx, el["y"] - 6), "bottom": (cx, el["y"] + el["height"] + 6)}[s]
    (x0, y0), (x1, y1) = anchor(a, side[0]), anchor(b, side[1])
    ar = base("arrow", x0, y0, x1 - x0, y1 - y0, stroke=color, style=style,
              roundness={"type": 2})
    ar.update({
        "points": [[0, 0], [x1 - x0, y1 - y0]], "lastCommittedPoint": None,
        "startBinding": {"elementId": a["id"], "focus": 0, "gap": 6},
        "endBinding": {"elementId": b["id"], "focus": 0, "gap": 6},
        "startArrowhead": None, "endArrowhead": "arrow", "elbowed": False,
    })
    a["boundElements"].append({"type": "arrow", "id": ar["id"]})
    b["boundElements"].append({"type": "arrow", "id": ar["id"]})
    return ar


def zone(x, y, w, h, title, bg):
    base("rectangle", x, y, w, h, bg=bg, stroke="#868e96", sw=1, style="dashed",
         roundness={"type": 3})
    label(x + 16, y + 10, w - 32, title, size=24)


RED, AMBER, GREEN, BLUE, GREY = "#ffc9c9", "#ffec99", "#b2f2bb", "#a5d8ff", "#e9ecef"

# ---------------------------------------------------------------- title
label(0, -190, 1700, "excal: where a frame's time goes, and how to win it back", size=40)
label(0, -130, 1900,
      "Measured on athens (RTX 3070, scale 1) unless noted. Today, with throttling, "
      "the clear and hairline workarounds and the forked runtime: pans ~30 fps on athens, "
      "7-11 fps on zenbook (Iris Xe, scale 2). Chromium: 60 fps on both. "
      "'measured' = from our benches; 'est.' = estimate, not yet measured.",
      size=18, color="#495057")

# ---------------------------------------------------------------- pipeline
zone(-40, -40, 560, 1420, "One frame today (pan, 663 elements)", "#f8f9fa")
px, pw = 0, 480
s1 = card(px, 30, pw, "1. Wheel / pointer event", bg=GREY)
s2 = card(px, 150, pw, "2. Excalidraw JS redraw (static canvas = background + one drawImage "
          "per visible element). measured 1.3-6.8 ms (Chromium 1.2-5.0)", bg=GREEN)
s3 = card(px, 330, pw, "3. getComputedStyle('--color-selection') on every redraw forces a full "
          "layout. measured 3.7 ms per redraw (Chromium ~0)", bg=AMBER)
s4 = card(px, 510, pw, "4. Oxreact turns each canvas into a Vello scene: static, interactive "
          "and new-element canvases are each window-sized", bg=GREY)
s5 = card(px, 690, pw, "5. Render thread: drain + Vello raster + composite. measured 11-15 ms "
          "p50, flat from 61 to 660 elements (zenbook 23-26 ms). THE BOTTLENECK",
          bg=RED, stroke="#c92a2a", sw=4)
s6 = card(px, 900, pw, "6. Commit deadline clamped to 8.3 ms: a 13 ms frame misses every other "
          "vsync, so 60 Hz becomes 30 Hz. measured frame spacing 33.3 ms", bg=RED)
s7 = card(px, 1080, pw, "7. Present (FIFO). Rare freeze seen only in the headless test "
          "compositor, on stock too", bg=GREY)
for a, b in [(s1, s2), (s2, s3), (s3, s4), (s4, s5), (s5, s6), (s6, s7)]:
    arrow(a, b, side=("bottom", "top"))
label(px, 1250, pw, "Unknown: how the 11-15 ms splits inside step 5 (release builds have no "
      "timers). Every runtime avenue below depends on that split.", size=18, color="#c92a2a")

# ---------------------------------------------------------------- avenue zones
cw = 400  # card width
gx = 640  # first avenue column

zone(gx - 30, -40, 2 * cw + 90, 220, "A. Measure first", "#fff9db")
a0 = card(gx, 30, 2 * cw + 30,
          "A0. Split step 5: release build with timers around drain, Vello encode, raster and "
          "composite, per canvas. Effort S. Decides between B1, B2 and B3 instead of guessing. "
          "Hits: step 5", bg=AMBER, min_h=110)
arrow(a0, s5, color="#e67700", style="dashed", side=("left", "right"))

zone(gx - 30, 220, 2 * cw + 90, 1000, "B. Oxreact runtime (our fork, invisible to Excalidraw)", "#e7f5ff")
b1 = card(gx, 290, cw,
          "B1. Frame pacing: let the render run one frame behind instead of an 8.3 ms deadline, "
          "and keep the newest READY frame (not the newest frame). est. 30 -> ~60 fps on athens "
          "if render < 16.7 ms; zenbook still too slow. Effort S-M, risk low. Hits: step 6",
          bg=BLUE, min_h=250)
b3 = card(gx + cw + 30, 290, cw,
          "B3. Skip empty canvases: interactive and new-element canvases are blank most frames; "
          "don't raster or composite a canvas that is just cleared. est. up to a third of step 5. "
          "Effort S, risk low. Hits: step 5", bg=BLUE, min_h=250)
b4 = card(gx, 590, cw,
          "B4. Composite canvases straight into the window pass: no intermediate window-sized "
          "texture per canvas. est. one full-window copy per canvas per frame. Effort M. "
          "Hits: step 5", bg=BLUE, min_h=230)
b5 = card(gx + cw + 30, 590, cw,
          "B5. Damage tracking: for selection, typing and small edits, raster only the changed "
          "tiles. Pans still redraw everything. Effort L. Hits: step 5 (non-pan frames)",
          bg=BLUE, min_h=230)
b6 = card(gx, 870, cw,
          "B6. Vello knobs: antialiasing mode (area vs MSAA), fine-raster settings. Gain "
          "unknown, cheap to try once A0 exists. Effort S. Hits: step 5", bg=BLUE, min_h=200)
b7 = card(gx + cw + 30, 870, cw,
          "B7. Smaller GPU memory blocks by default (done: 4 MiB) and replay failed draws after "
          "out-of-memory so shapes never stay blank. Stability, not speed. Effort S-M",
          bg=BLUE, min_h=200)
arrow(b1, s6, color="#1971c2", side=("left", "right"))

cx = gx + 2 * cw + 120
zone(cx - 30, -40, 2 * cw + 90, 560, "C. App side (excal only)", "#ebfbee")
c1 = card(cx, 30, cw,
          "C1. Cache the selection colour: answer getComputedStyle('--color-selection') from a "
          "per-theme cache. measured cost removed: 3.7 ms JS per redraw. Effort S, risk low "
          "(invalidate on theme change). Hits: step 3", bg=GREEN, min_h=230)
c2 = card(cx + cw + 30, 30, cw,
          "C2. Lower resolution while moving: render at 1x on a 2x screen during pan/zoom, full "
          "resolution when idle. est. 4x fewer pixels in motion on zenbook. Effort M, risk: "
          "canvas reallocation cost, visible sharpening pop. Hits: steps 4-5", bg=GREEN, min_h=230)
c0 = card(cx, 300, 2 * cw + 30,
          "Already shipped: render throttling (one redraw per frame), the clear and hairline "
          "workarounds, line-to-pixel wheel deltas. They took pans from 10-40 to 45-61 frames "
          "per 2 s burst and removed the 0.2-0.6 s freezes.", bg=GREY, min_h=150)
# (no arrow from C1: it would cut across zone B; the card says "Hits: step 3")

zone(cx - 30, 560, 2 * cw + 90, 380, "D. Excalidraw itself (patch or upstream PR)", "#fff4e6")
d1 = card(cx, 630, cw,
          "D1. Pan by shifting the previous static bitmap and drawing only the newly exposed "
          "strips. est. pan cost proportional to the strip, not the window. Effort M. Breaks "
          "our 'Excalidraw unmodified' rule unless upstream takes it", bg="#ffd8a8", min_h=270)
d2 = card(cx + cw + 30, 630, cw,
          "D2. Read the selection colour once per theme change (upstream PR). Replaces C1 for "
          "everyone. Effort S, depends on the Excalidraw maintainers", bg="#ffd8a8", min_h=270)

zone(cx - 30, 980, 2 * cw + 90, 480, "E. Swap the engine", "#f3f0ff")
e1 = card(cx, 1050, cw,
          "E1. Tauri / WebKitGTK: measured 60 fps on zenbook at 2x, no zoom-out crash; ~2x RAM, "
          "one process per file. Already built", bg="#d0bfff", min_h=180)
e2 = card(cx + cw + 30, 1050, cw,
          "E2. CEF / Chromium: 60 fps everywhere (measured in Chromium); +150 MB binary and much "
          "more RAM", bg="#d0bfff", min_h=180)
e3 = card(cx, 1260, 2 * cw + 30,
          "E3. Skia instead of Vello as Oxreact's Canvas 2D backend: what Chromium does, mature "
          "image blitting. Effort XL", bg="#d0bfff", min_h=120)

# ---------------------------------------------------------------- the pick
pick_x = gx
pick = card(pick_x, 1500, 4 * cw + 150,
            "MY PICK: B2, an image-only fast path in the runtime, after A0 confirms that Vello "
            "raster is most of step 5. Excalidraw's static canvas each frame is a background fill "
            "plus one drawImage per element (and a few rectangular clips for frames). That is a "
            "list of textured quads, yet Oxreact sends it through a vector rasterizer that does "
            "full-window compute work. Recognize image-only canvas scenes and draw them as "
            "instanced GPU quads (scissor for rect clips, fall back to Vello for anything else). "
            "est. step 5 from 11-15 ms to ~2-4 ms on athens and the largest relative win on "
            "zenbook, because it removes per-pixel raster work instead of hiding it. Ship B1 "
            "(pacing) and C1 (selection colour) first: small, safe, and they compound with B2. "
            "Effort M-L, risk medium (clip, transform and alpha edge cases, guarded by "
            "pixel-equivalence tests).",
            size=22, bg="#fff3bf", stroke="#e8590c", sw=4)
arrow(pick, s5, color="#e8590c", side=("left", "right"))

doc = {
    "type": "excalidraw", "version": 2, "source": "https://excalidraw.com",
    "elements": elements,
    "appState": {"viewBackgroundColor": "#ffffff", "gridSize": None},
    "files": {},
}
json.dump(doc, open(sys.argv[1], "w"), indent=1)
print(len(elements), "elements ->", sys.argv[1])
