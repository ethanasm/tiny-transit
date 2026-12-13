"""Crops centred on each station with OSM transit lanes (magenta), car lanes (cyan), GTFS metro/BART shapes (yellow) and stops."""
import json, math, os, sys
from PIL import Image, ImageDraw
Image.MAX_IMAGE_PIXELS = None
md, outp = sys.argv[1], sys.argv[2]
m = json.load(open(f"{md}/manifest.json")); o = m["origin"]; g = m["georef"]; T = m["tileSize"]; lv = m["levels"][0]
REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
lanes = json.load(open(f"{REPO}/shared/data/lanes.json"))["lanes"]; st = json.load(open(f"{REPO}/shared/data/static.json"))
def P(lat, lon):
    e = (lon - o["lon"]) * 111320 * math.cos(math.radians(o["lat"])); n = (lat - o["lat"]) * 110540
    return g[0] * e + g[1] * n + g[2], g[3] * e + g[4] * n + g[5]
def crop(x0, y0, w, h):
    im = Image.new("RGB", (w, h))
    for r in range(max(0, y0 // T), min(lv["rows"], (y0 + h) // T + 1)):
        for c in range(max(0, x0 // T), min(lv["cols"], (x0 + w) // T + 1)):
            im.paste(Image.open(f"{md}/z0/{c}_{r}.jpg"), (c * T - x0, r * T - y0))
    return im
tiles = []
for pl in st["places"]:
    if not pl["station"]: continue
    s0 = pl["stops"][0]; cx, cy = P(s0["lat"], s0["lon"])
    x0, y0 = int(cx - 300), int(cy - 300)
    im = crop(x0, y0, 600, 600); d = ImageDraw.Draw(im)
    sh = lambda pts: [(x - x0, y - y0) for x, y in pts]
    for L in lanes:
        pts = sh([P(a, b) for a, b in L["points"]])
        d.line(pts, fill=(255, 0, 200) if L["transitOnly"] else (0, 230, 255), width=1)
    for s in st["shapes"]:
        if s["level"] == "street": continue
        pts = sh([P(q["lat"], q["lon"]) if isinstance(q, dict) else P(*q) for q in s["points"]])
        d.line(pts, fill=(255, 220, 0), width=2)
    for s in pl["stops"]:
        x, y = P(s["lat"], s["lon"]); d.ellipse((x - x0 - 5, y - y0 - 5, x - x0 + 5, y - y0 + 5), outline=(0, 0, 0), width=2)
    d.text((6, 6), pl["name"], fill=(0, 0, 0))
    tiles.append(im)
W = 4; rows = (len(tiles) + W - 1) // W
sheet = Image.new("RGB", (W * 610, rows * 610), "white")
for i, t in enumerate(tiles): sheet.paste(t, ((i % W) * 610, (i // W) * 610))
sheet.save(outp, quality=85); print(len(tiles))
