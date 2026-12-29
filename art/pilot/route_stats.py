"""Per line: how much of its street route inside the map runs behind a building, from MAP_DIR/occlusion.png.
  route_stats.py MAP_DIR REPO"""
import json, math, sys, collections
from pathlib import Path
import cv2
import numpy as np
md, REPO = sys.argv[1], sys.argv[2]
m = json.load(open(f"{md}/manifest.json")); oc = json.load(open(f"{md}/occlusion.json")); SC = oc["scale"]
mask = cv2.imread(f"{md}/occlusion.png", cv2.IMREAD_UNCHANGED)
if mask is None: sys.exit(f"Cannot read {md}/occlusion.png")
o, g = m["origin"], m["georef"]; cl = math.cos(math.radians(o["lat"]))
# A corridor fills only part of the canvas. Count each drawn sample once,
# even where coverage rectangles overlap. Old rectangular maps have no extent.
extent = Path(md) / "extent.json"
coverage = json.loads(extent.read_text()) if extent.is_file() else {}
rects = coverage.get("rects", [(0, 0, m["width"], m["height"])])
right = min(m["width"], coverage.get("maxVisibleX", m["width"]))


def in_art(xs, ys):
    drawn = np.zeros(xs.shape, dtype=bool)
    for x0, y0, x1, y1 in rects:
        drawn |= (xs >= x0) & (xs < x1) & (ys >= y0) & (ys < y1)
    return drawn & (xs >= 0) & (xs < right) & (ys >= 0) & (ys < m["height"])


def project(lat, lon):
    e = (lon - o["lon"]) * 111320 * cl; n = (lat - o["lat"]) * 110540
    return e, n, g[0] * e + g[1] * n + g[2], g[3] * e + g[4] * n + g[5]


st = json.load(open(f"{REPO}/shared/data/static.json")); mode = {(l["agency"], l["line"]): l["mode"] for l in st["lines"]}
tot, hid = collections.Counter(), collections.Counter()
for s in st["shapes"]:
    if s["level"] != "street": continue
    p = np.array(s["points"])
    east, north, x, y = project(p[:, 0], p[:, 1])
    # Pixel scale varies by heading in this oblique map. Sample the mask
    # every two pixels but weight each midpoint by its share of ground length.
    distances = np.hypot(np.diff(east), np.diff(north))
    samples = []
    for i in range(len(x) - 1):
        dx, dy = x[i + 1] - x[i], y[i + 1] - y[i]
        n = max(1, math.ceil(math.hypot(dx, dy) / 2))
        t = (np.arange(n) + 0.5) / n
        samples.append(np.column_stack((x[i] + dx * t, y[i] + dy * t, np.full(n, distances[i] / n))))
    if not samples:
        continue
    xs, ys, metres = np.concatenate(samples).T
    ok = in_art(xs, ys)
    covered = mask[(ys[ok] / SC).astype(int), (xs[ok] / SC).astype(int)] > 0
    tot[s["line"]] += metres[ok].sum()
    hid[s["line"]] += metres[ok][covered].sum()
print("| Line | Mode | Route in map (m, both directions) | Behind a building |\n|:--|:--|--:|--:|")
for ln in sorted(tot, key=lambda k: -hid[k] / max(tot[k], 1)):
    if tot[ln] < 100: continue
    md_ = next((v for (a, l), v in mode.items() if l == ln), "")
    print(f"| {ln} | {md_} | {tot[ln]:.0f} | {100 * hid[ln] / tot[ln]:.0f}% |")
