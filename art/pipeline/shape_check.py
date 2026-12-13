"""How far do the GTFS street shapes in static.json run from real streets? Distance from points every 2 m
along each shape to the nearest OSM lane (lanes.json), counted only where OSM lanes exist within 40 m."""
import json, math, sys, collections
import numpy as np
from scipy.spatial import cKDTree
REPO = sys.argv[1]
st = json.load(open(f"{REPO}/shared/data/static.json")); lanes = json.load(open(f"{REPO}/shared/data/lanes.json"))["lanes"]
o = (37.7793, -122.4193); cl = math.cos(math.radians(o[0]))
en = lambda p: np.stack([(p[:, 1] - o[1]) * 111320 * cl, (p[:, 0] - o[0]) * 110540], 1)
pts = []
for L in lanes:
    p = en(np.array(L["points"]))
    for i in range(len(p) - 1):
        n = max(2, int(np.linalg.norm(p[i + 1] - p[i]) / 1)); pts.append(np.linspace(p[i], p[i + 1], n))
tree = cKDTree(np.vstack(pts))
tot, far, worst = collections.Counter(), collections.Counter(), collections.defaultdict(float)
for s in st["shapes"]:
    if s["level"] != "street": continue
    p = en(np.array(s["points"]))
    for i in range(len(p) - 1):
        n = max(2, int(np.linalg.norm(p[i + 1] - p[i]) / 2)); q = np.linspace(p[i], p[i + 1], n)
        dd, _ = tree.query(q); ok = dd < 40
        tot[s["line"]] += ok.sum(); far[s["line"]] += (dd[ok] > 6).sum()
        if ok.any(): worst[s["line"]] = max(worst[s["line"]], dd[ok].max())
for ln in sorted(tot, key=lambda k: -far[k] / max(tot[k], 1)):
    if tot[ln] > 25: print(f"{ln:6s} {tot[ln] * 2:6d} m near OSM roads, {100 * far[ln] / tot[ln]:4.0f}% more than 6 m off, worst {worst[ln]:4.0f} m")
