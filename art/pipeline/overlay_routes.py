"""Overlay every street-level route shape (static.json) and every OSM lane (lanes.json) on the map art.
  overlay_routes.py MAP_DIR OUT.jpg [lat,lon,label ...]   crops of 140x140 m around each point (2x zoom)"""
import json, math, os, sys
import numpy as np, cv2
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from align import load, projector, REPO
md, outp = sys.argv[1], sys.argv[2]
m, art = load(md); P, Ai = projector(m); ppm = m["pxPerMetre"]
st = json.load(open(f"{REPO}/shared/data/static.json")); lanes = json.load(open(f"{REPO}/shared/data/lanes.json"))["lanes"]
lines = {l["id"] if "id" in l else l["name"]: l for l in st["lines"]}
im = art[..., ::-1].copy()
for L in lanes:
    p = np.array(L["points"]); x, y = P(p[:, 0], p[:, 1])
    cv2.polylines(im, [np.stack([x, y], 1).round().astype(np.int32)], False, (255, 0, 200) if L["transitOnly"] else (255, 230, 0), 1, cv2.LINE_AA)
COL = {"bus": (0, 140, 255), "cablecar": (0, 0, 255), "streetcar": (0, 200, 0), "metro": (200, 0, 120), "bart": (0, 0, 0)}
for s in st["shapes"]:
    if s["level"] != "street": continue
    p = np.array([(q["lat"], q["lon"]) if isinstance(q, dict) else q for q in s["points"]]); x, y = P(p[:, 0], p[:, 1])
    ag = s["line"]; mode = next((l["mode"] for l in st["lines"] if l["line"] == ag and l["agency"] == s["agency"]), "bus")
    cv2.polylines(im, [np.stack([x, y], 1).round().astype(np.int32)], False, COL.get(mode, (0, 140, 255)), 2, cv2.LINE_AA)
crops = []
for arg in sys.argv[3:]:
    la, lo, lab = arg.split(",", 2); cx, cy = P(float(la), float(lo)); h = int(70 * ppm)
    x0, y0 = int(cx) - h, int(cy) - h
    c = np.full((2 * h, 2 * h, 3), 255, np.uint8)
    ys, xs = slice(max(0, y0), max(0, y0 + 2 * h)), slice(max(0, x0), max(0, x0 + 2 * h))
    sub = im[ys, xs]; c[ys.start - y0:ys.start - y0 + sub.shape[0], xs.start - x0:xs.start - x0 + sub.shape[1]] = sub
    c = cv2.resize(c, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC); cv2.putText(c, lab, (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)
    crops.append(c)
if crops:
    n = 3; rows = [np.hstack(crops[i:i + n] + [np.full_like(crops[0], 255)] * (n - len(crops[i:i + n]))) for i in range(0, len(crops), n)]
    cv2.imwrite(outp, np.vstack(rows), [cv2.IMWRITE_JPEG_QUALITY, 85])
else:
    cv2.imwrite(outp, cv2.resize(im, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 85])
