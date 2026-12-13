"""Street shapes in static.json vs the OSM roads and rails they were snapped to (tools/osm/cache/routes.json):
share of length more than 6 m from the nearest way, counted where a way is within 40 m."""
import json, math, sys, collections
import numpy as np
from scipy.spatial import cKDTree
REPO = sys.argv[1]
st = json.load(open(f"{REPO}/shared/data/static.json"))
el = json.load(open(f"{REPO}/tools/osm/cache/routes.json"))["elements"]
nodes = {e["id"]: (e["lat"], e["lon"]) for e in el if e["type"] == "node"}
o = (37.7793, -122.4193); cl = math.cos(math.radians(o[0]))
en = lambda p: np.stack([(p[:, 1] - o[1]) * 111320 * cl, (p[:, 0] - o[0]) * 110540], 1)
pts = []
for w in el:
    if w["type"] != "way": continue
    ll = [nodes[n] for n in w["nodes"] if n in nodes]
    if len(ll) < 2: continue
    p = en(np.array(ll))
    for i in range(len(p) - 1):
        pts.append(np.linspace(p[i], p[i + 1], max(2, int(np.linalg.norm(p[i + 1] - p[i])))))
tree = cKDTree(np.vstack(pts))
tot, far, worst = collections.Counter(), collections.Counter(), collections.defaultdict(float)
for s in st["shapes"]:
    if s["level"] != "street": continue
    p = en(np.array(s["points"]))
    for i in range(len(p) - 1):
        q = np.linspace(p[i], p[i + 1], max(2, int(np.linalg.norm(p[i + 1] - p[i]) / 2)))
        dd, _ = tree.query(q); ok = dd < 40
        tot[s["line"]] += ok.sum(); far[s["line"]] += (dd[ok] > 6).sum()
        if ok.any(): worst[s["line"]] = max(worst[s["line"]], dd[ok].max())
for ln in sorted(tot, key=lambda k: -far[k] / max(tot[k], 1)):
    if tot[ln] > 25: print(f"{ln:6s} {tot[ln] * 2:6d} m, {100 * far[ln] / tot[ln]:4.1f}% more than 6 m off, worst {worst[ln]:4.0f} m")
