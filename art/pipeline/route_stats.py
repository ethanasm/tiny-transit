"""Per line: how much of its street route inside the map runs behind a building, from MAP_DIR/occlusion.png.
  route_stats.py MAP_DIR REPO"""
import json, math, sys, collections
from pathlib import Path
import numpy as np
from PIL import Image
md, REPO = sys.argv[1], sys.argv[2]
m = json.load(open(f"{md}/manifest.json")); oc = json.load(open(f"{md}/occlusion.json")); SC = oc["scale"]
mask = np.asarray(Image.open(f"{md}/occlusion.png")); o, g = m["origin"], m["georef"]; cl = math.cos(math.radians(o["lat"]))
# A corridor fills only part of the canvas. Count each drawn sample once,
# even where coverage rectangles overlap. Old rectangular maps have no extent.
extent = Path(md) / "extent.json"
rects = json.loads(extent.read_text())["rects"] if extent.is_file() else [(0, 0, m["width"], m["height"])]


def in_art(xs, ys):
    drawn = np.zeros(xs.shape, dtype=bool)
    for x0, y0, x1, y1 in rects:
        drawn |= (xs >= x0) & (xs < x1) & (ys >= y0) & (ys < y1)
    return drawn & (xs >= 0) & (xs < m["width"]) & (ys >= 0) & (ys < m["height"])


def P(lat, lon):
    e = (lon - o["lon"]) * 111320 * cl; n = (lat - o["lat"]) * 110540
    return g[0] * e + g[1] * n + g[2], g[3] * e + g[4] * n + g[5]
st = json.load(open(f"{REPO}/shared/data/static.json")); mode = {(l["agency"], l["line"]): l["mode"] for l in st["lines"]}
tot, hid = collections.Counter(), collections.Counter()
for s in st["shapes"]:
    if s["level"] != "street": continue
    p = np.array(s["points"]); x, y = P(p[:, 0], p[:, 1])
    samples = []
    for i in range(len(x) - 1):
        n = max(2, int(math.hypot(x[i + 1] - x[i], y[i + 1] - y[i]) / 2))
        samples.append(np.linspace((x[i], y[i]), (x[i + 1], y[i + 1]), n))
    if not samples:
        continue
    xs, ys = np.concatenate(samples).T
    ok = in_art(xs, ys)
    tot[s["line"]] += ok.sum()
    hid[s["line"]] += (mask[(ys[ok] / SC).astype(int), (xs[ok] / SC).astype(int)] > 0).sum()
print("| Line | Mode | Route in map (m, both directions) | Behind a building |\n|:--|:--|--:|--:|")
for ln in sorted(tot, key=lambda k: -hid[k] / max(tot[k], 1)):
    if tot[ln] * 2 / m["pxPerMetre"] < 100: continue
    md_ = next((v for (a, l), v in mode.items() if l == ln), "")
    print(f"| {ln} | {md_} | {tot[ln] * 2 / m['pxPerMetre']:.0f} | {100 * hid[ln] / tot[ln]:.0f}% |")
