"""Measure georef residuals: in windows over the map, find the shift that best puts the OSM car lanes on
road-coloured pixels (flat neutral grey) of the drawn art. Prints a table of (dx, dy) px per window."""
import json, math, os, sys
import numpy as np, cv2
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
md = sys.argv[1]; WIN = int(sys.argv[2]) if len(sys.argv) > 2 else 1200
m = json.load(open(f"{md}/manifest.json")); o = m["origin"]; g = m["georef"]; T = m["tileSize"]; lv = m["levels"][0]
REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
lanes = json.load(open(f"{REPO}/shared/data/lanes.json"))["lanes"]
W, H = m["width"], m["height"]
full = Image.new("RGB", (W, H))
for r in range(lv["rows"]):
    for c in range(lv["cols"]):
        full.paste(Image.open(f"{md}/z0/{c}_{r}.jpg"), (c * T, r * T))
a = np.asarray(full).astype(np.int16)
mx, mn = a.max(-1), a.min(-1)
road = ((mx - mn) < 14) & (mx > 105) & (mx < 190)
road = cv2.GaussianBlur(road.astype(np.float32), (0, 0), 2)
lane = np.zeros((H, W), np.uint8)
def P(lat, lon):
    e = (lon - o["lon"]) * 111320 * math.cos(math.radians(o["lat"])); n = (lat - o["lat"]) * 110540
    return g[0] * e + g[1] * n + g[2], g[3] * e + g[4] * n + g[5]
for L in lanes:
    if L["transitOnly"]: continue
    pts = np.array([P(la, lo) for la, lo in L["points"]], np.int32)
    cv2.polylines(lane, [pts], False, 1, 1)
R = 200
print("window centre (x,y) : best dx dy  (score gain)")
res = []
for y0 in range(0, H - WIN // 2, WIN // 2):
    for x0 in range(0, max(1, W - WIN // 2), WIN // 2):
        ln = lane[y0:y0 + WIN, x0:x0 + WIN].astype(np.float32)
        if ln.sum() < 400: continue
        rd = cv2.copyMakeBorder(road[y0:y0 + WIN, x0:x0 + WIN], R, R, R, R, cv2.BORDER_CONSTANT, value=0)
        sc = cv2.matchTemplate(rd, ln, cv2.TM_CCORR)
        iy, ix = np.unravel_index(sc.argmax(), sc.shape)
        gain = sc.max() / max(sc[R, R], 1e-6)
        res.append((x0 + WIN // 2, y0 + WIN // 2, ix - R, iy - R, gain))
        print(f"({x0 + WIN // 2:5d},{y0 + WIN // 2:6d}) : {ix - R:+4d} {iy - R:+4d}  ({gain:.2f})")
json.dump([[float(v) for v in r] for r in res], open(f"{md}/../lanefit.json", "w"))
