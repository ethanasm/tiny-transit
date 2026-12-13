"""Occlusion mask for the map: the height above ground of whatever is drawn at each point of the map.

Buildings come from OpenStreetMap with their heights (`height`, else 3.2 m per `building:levels`, else 10 m)
and are extruded in the map's own projection: a point (E, N) at height z metres is drawn at the manifest's
georef of (E, N) moved up by z * kPxPerMetre px. For every map pixel the mask keeps the greatest height of
any building surface drawn there, which is the surface nearest the camera; open ground is 0.

A thing at ground point g and height z (a vehicle roof, say) projects to p = georef(g) - (0, z * k). It is
hidden by a building exactly when mask(p) > z. So a street vehicle is hidden where mask(georef(g)) > 0,
and a 3 m bus shows its roof over a 2 m wall.

Writes MAP_DIR/occlusion.png (8-bit grey, 1 m per level, clamped at 255 m, 1/SCALE of the full map in each
direction: mask pixel (i, j) covers full-map px x in [SCALE*j, SCALE*j+SCALE), y likewise) and
MAP_DIR/occlusion.json describing it.
  occlusion.py MAP_DIR BUILDINGS_OSM.json [--scale 4]"""
import json, math, os, sys
import numpy as np, cv2
from PIL import Image

def height(t):
    for key in ("height", "building:height"):
        try: return float(str(t[key]).replace("m", " ").split()[0])
        except (KeyError, ValueError, IndexError): pass
    try: return 3.2 * float(str(t["building:levels"]).split(";")[0])
    except (KeyError, ValueError): return 10.0

def main():
    md, bpath = sys.argv[1], sys.argv[2]
    SC = int(sys.argv[sys.argv.index("--scale") + 1]) if "--scale" in sys.argv else 4
    m = json.load(open(f"{md}/manifest.json")); K = json.load(open(f"{md}/geom.json"))["kPxPerMetre"]
    o, g = m["origin"], m["georef"]; cl = math.cos(math.radians(o["lat"]))
    W, H = -(-m["width"] // SC), -(-m["height"] // SC)
    def P(lat, lon):   # full-map px, as shared/src/project.ts does
        e = (lon - o["lon"]) * 111320 * cl; n = (lat - o["lat"]) * 110540
        return g[0] * e + g[1] * n + g[2], g[3] * e + g[4] * n + g[5]
    d = json.load(open(bpath))["elements"]
    nodes = {e["id"]: (e["lat"], e["lon"]) for e in d if e["type"] == "node"}
    ways = {e["id"]: e for e in d if e["type"] == "way"}
    polys = []   # (outline px at ground, height m)
    for e in d:
        t = e.get("tags", {})
        if "building" not in t and "building:part" not in t: continue
        # underground stations (layer -1 under Market) and free-standing roofs/canopies hide nothing at street level
        if str(t.get("layer", "0")).startswith("-") or t.get("location") == "underground" or t.get("building") == "roof": continue
        if e["type"] == "way": rings = [e["nodes"]]
        elif e["type"] == "relation": rings = [ways[mb["ref"]]["nodes"] for mb in e.get("members", []) if mb["type"] == "way" and mb.get("role") == "outer" and mb["ref"] in ways]
        else: continue
        for r in rings:
            p = np.array([nodes[n] for n in r if n in nodes])
            if len(p) < 3: continue
            x, y = P(p[:, 0], p[:, 1]); polys.append((np.stack([x, y], 1) / SC, height(t)))
    mask = np.zeros((H, W), np.float32)
    kk = K / SC; step = 1.0
    for base, h in polys:
        top = base[:, 1].min() - kk * h; x0, x1 = int(base[:, 0].min()) - 1, int(base[:, 0].max()) + 2
        y0, y1 = int(top) - 1, int(base[:, 1].max()) + 2
        if x1 < 0 or y1 < 0 or x0 >= W or y0 >= H: continue
        loc = np.zeros((y1 - y0, x1 - x0), np.float32)
        for z in np.arange(0, h + 1e-6, step / max(1, kk) if kk > 1 else step):   # slices about one pixel apart
            q = (base - [x0, y0 + kk * z]) * 16
            lay = np.zeros_like(loc, np.uint8); cv2.fillPoly(lay, [q.round().astype(np.int32)], 1, shift=4)
            np.maximum(loc, np.where(lay > 0, max(z, 0.5), 0), out=loc)
        ys, xs = slice(max(0, y0), min(H, y1)), slice(max(0, x0), min(W, x1))
        sub = loc[ys.start - y0:ys.stop - y0, xs.start - x0:xs.stop - x0]
        np.maximum(mask[ys, xs], sub, out=mask[ys, xs])
    out = np.clip(np.round(mask), 0, 255).astype(np.uint8)
    out[(mask > 0) & (out == 0)] = 1
    Image.fromarray(out).save(f"{md}/occlusion.png", optimize=True)
    json.dump({"path": "map/occlusion.png", "scale": SC, "units": "metres above ground, 1 per grey level, 0 = open ground, clamped at 255",
               "kPxPerMetre": K, "source": "OpenStreetMap buildings (ODbL), heights from height / building:levels / 10 m default; underground buildings and free-standing roofs left out",
               "use": "point (lat, lon, z metres): (x, y) = project(manifest, lat, lon); y -= z * kPxPerMetre; hidden when mask[floor(y / scale)][floor(x / scale)] > z"},
              open(f"{md}/occlusion.json", "w"), indent=2)
    print(f"occlusion {W}x{H}, {os.path.getsize(f'{md}/occlusion.png') / 1024:.0f} KB, {len(polys)} buildings, {(out > 0).mean() * 100:.0f}% covered")

if __name__ == "__main__":
    main()
