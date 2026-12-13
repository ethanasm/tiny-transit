"""Two independent checks of where things sit, in windows of about 60 m:
 1. photo vs OSM buildings: OSM footprints extruded by their LiDAR heights, drawn as roof outlines and wall
    edges, against edges in the Google Earth photo map (same geometry as the art). This is the georef error.
 2. art vs photo: edges of the drawn art against edges of the photo. This is how far the model moved things.
  georef_check.py PHOTO_MAP_DIR ART_MAP_DIR K_PX_PER_M OUT_DIR"""
import json, math, os, sys
import numpy as np, cv2
from scipy.ndimage import gaussian_filter
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from align import load, projector
pd, ad, K, od = sys.argv[1], sys.argv[2], float(sys.argv[3]), sys.argv[4]; os.makedirs(od, exist_ok=True)
m, photo = load(pd); _, art = load(ad); P, Ai = projector(m); ppm = m["pxPerMetre"]; H, W = photo.shape[:2]
d = json.load(open("map/osm_buildings/buildings.json"))["elements"]
nodes = {e["id"]: (e["lat"], e["lon"]) for e in d if e["type"] == "node"}
def height(t):
    for k in ("height", "building:height"):
        try: return float(str(t[k]).split()[0])
        except (KeyError, ValueError, IndexError): pass
    return None
wire = np.zeros((H, W), np.uint8)
for e in d:
    if e["type"] != "way" or "tags" not in e: continue
    h = height(e["tags"])
    if h is None: continue
    p = np.array([nodes[n] for n in e["nodes"] if n in nodes])
    if len(p) < 3: continue
    x, y = P(p[:, 0], p[:, 1]); roof = np.stack([x, y - K * h], 1)
    cv2.polylines(wire, [roof.round().astype(np.int32)], True, 1, 1)
def edges(img):
    g = cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)
    e = cv2.Canny(cv2.GaussianBlur(g, (0, 0), 1.2), 40, 110)
    return e > 0
def nccmap(A, B, WIN, R, minfrac):
    A = gaussian_filter(A.astype(np.float32), 1.5); Bf = gaussian_filter(B.astype(np.float32), 1.5); out = []
    for y0 in range(R, H - WIN - R, WIN // 2):
        for x0 in range(R, W - WIN - R, WIN // 2):
            t = A[y0:y0 + WIN, x0:x0 + WIN]
            if (t > 0.2).mean() < minfrac: continue
            sc = cv2.matchTemplate(Bf[y0 - R:y0 + WIN + R, x0 - R:x0 + WIN + R], t, cv2.TM_CCOEFF_NORMED)
            iy, ix = np.unravel_index(sc.argmax(), sc.shape)
            if min(iy, ix) < 2 or max(iy, ix) > 2 * R - 2: continue      # peak on the search edge: no answer
            s2 = sc.copy(); s2[max(0, iy - 5):iy + 6, max(0, ix - 5):ix + 6] = -1
            out.append((x0 + WIN / 2, y0 + WIN / 2, ix - R, iy - R, sc[iy, ix], sc[iy, ix] - s2.max()))
    return np.array(out)
def summary(tag, v, minconf):
    v = v[v[:, 5] > minconf]
    e = np.array([Ai @ q for q in v[:, 2:4]]); dist = np.hypot(e[:, 0], e[:, 1])
    s = (f"{tag}: {len(v)} windows, |error| mean {dist.mean():.1f} m, median {np.median(dist):.1f} m, p90 {np.percentile(dist, 90):.1f} m, "
         f"max {dist.max():.1f} m; mean E {e[:, 0].mean():+.1f} N {e[:, 1].mean():+.1f} m")
    print(s, flush=True); return s, v
WIN, R = int(float(os.environ.get("WIN_M", 60)) * ppm), int(float(os.environ.get("SEARCH_M", 12)) * ppm)
pe, ae = edges(photo), edges(art)
v1 = nccmap(wire, pe, WIN, R, 0.01); s1, v1 = summary("photo vs OSM buildings (georef)", v1, 0.03)
v2 = nccmap(ae, pe, WIN, R, 0.03); s2, v2 = summary("art vs photo (model drift)", v2, 0.03)
np.save(f"{od}/georef_vec.npy", v1); np.save(f"{od}/drift_vec.npy", v2)
open(f"{od}/georef_check.txt", "w").write(s1 + "\n" + s2 + "\n")
