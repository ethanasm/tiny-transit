"""Occlusion mask for the map: the height above ground of whatever is drawn at each point of the map.

Buildings come from OpenStreetMap with their heights (`height`, else 3.2 m per `building:levels`, else 10 m)
and are extruded in the map's own projection: a point (E, N) at height z metres is drawn at the manifest's
georef of (E, N) moved up by z * kPxPerMetre px. For every map pixel the mask keeps the greatest height of
any building surface drawn there, which is the surface nearest the camera; open ground is 0.

A thing at ground point g and height z (a vehicle roof, say) projects to p = georef(g) - (0, z * k). It is
hidden by a building exactly when mask(p) > z. So a street vehicle is hidden where mask(georef(g)) > 0,
and a 3 m bus shows its roof over a 2 m wall.

Some buildings in the art are not in OpenStreetMap (pier sheds, kiosks, the buildings by the fountain at
the foot of Market). occluders.json next to this script lists them as drawn: each one's outline in
full-map px around everything the art draws of it, roof and walls, and its height in metres. The outline
is filled at that height over the OSM buildings. A street point inside a building's drawn outline is
behind or under it, so the fill gives the same answer as an extruded footprint for anything lower than
the building. The mask follows the art: if the art is redrawn, trace them again.

Writes MAP_DIR/occlusion.png (8-bit grey, 1 m per level, clamped at 255 m, 1/SCALE of the full map in each
direction: mask pixel (i, j) covers full-map px x in [SCALE*j, SCALE*j+SCALE), y likewise) and
MAP_DIR/occlusion.json describing it.
  occlusion.py MAP_DIR BUILDINGS_OSM.json [--scale 4] [--occluders FILE.json]"""
import json, math, os, sys
import numpy as np, cv2
from PIL import Image

def num(v):
    return float(str(v).replace("m", " ").split(";")[0].split()[0])

def height(t):
    for key in ("height", "building:height"):
        try: return num(t[key])
        except (KeyError, ValueError, IndexError): pass
    try: return 3.2 * num(t["building:levels"])
    except (KeyError, ValueError, IndexError): return 10.0

def min_height(t):   # skybridges and overhangs start above the street
    try: return num(t["min_height"])
    except (KeyError, ValueError, IndexError): pass
    try: return 3.2 * num(t["building:min_level"])
    except (KeyError, ValueError, IndexError): return 0.0

def join(seqs):
    """Join ways end to end into closed rings (a multipolygon's outer ring is often split across ways)."""
    seqs = [list(s) for s in seqs if len(s) > 1]; rings = []
    while seqs:
        r = seqs.pop(0)
        while r[0] != r[-1]:
            for i, s in enumerate(seqs):
                if s[0] == r[-1]: r += s[1:]; break
                if s[-1] == r[-1]: r += s[-2::-1]; break
            else: break   # open ring: leave it as it is, fillPoly closes it
            seqs.pop(i)
        rings.append(r)
    return rings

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
    def px(ring):   # mask px; a mask pixel's centre is at +0.5, to match floor(x / scale) in the lookup
        p = np.array([nodes[n] for n in ring if n in nodes])
        if len(p) < 3: return None
        x, y = P(p[:, 0], p[:, 1]); return np.stack([x, y], 1) / SC - 0.5
    shapes = []   # (outer rings, inner rings, min height m, height m, is a building:part)
    for e in d:
        t = e.get("tags", {})
        if "building" not in t and "building:part" not in t: continue
        # underground stations (layer -1 under Market) and free-standing roofs/canopies hide nothing at street level
        if str(t.get("layer", "0")).startswith("-") or t.get("location") == "underground" or t.get("building") == "roof": continue
        if e["type"] == "way": outer, inner = [e["nodes"]], []
        elif e["type"] == "relation":
            mem = [mb for mb in e.get("members", []) if mb["type"] == "way" and mb["ref"] in ways]
            outer = join([ways[mb["ref"]]["nodes"] for mb in mem if mb.get("role") != "inner"])
            inner = join([ways[mb["ref"]]["nodes"] for mb in mem if mb.get("role") == "inner"])
        else: continue
        outer = [q for q in map(px, outer) if q is not None]; inner = [q for q in map(px, inner) if q is not None]
        if outer: shapes.append((outer, inner, min_height(t), height(t), "building:part" in t))
    # Simple 3D Buildings: where parts are mapped inside an outline, the parts are the building and the outline is not drawn
    cents = [o_[0].mean(0) for o_, _, _, _, part in shapes if part]
    def has_parts(outer):
        return any(cv2.pointPolygonTest(r.astype(np.float32), (float(c[0]), float(c[1])), False) >= 0 for r in outer for c in cents)
    shapes = [s for s in shapes if s[4] or not has_parts(s[0])]
    mask = np.zeros((H, W), np.float32)
    kk = K / SC; step = 1.0 / max(1.0, kk)   # slices about one mask pixel apart
    for outer, inner, z0, h, _ in shapes:
        if h <= z0: continue
        allp = np.vstack(outer); x0, x1 = int(allp[:, 0].min()) - 1, int(allp[:, 0].max()) + 2
        y0, y1 = int(allp[:, 1].min() - kk * h) - 1, int(allp[:, 1].max()) + 2
        if x1 < 0 or y1 < 0 or x0 >= W or y0 >= H: continue
        loc = np.zeros((y1 - y0, x1 - x0), np.float32)
        for z in np.append(np.arange(z0, h, step), h):   # the last slice is the roof itself
            lay = np.zeros_like(loc, np.uint8); sh = lambda r: ((r - [x0, y0 + kk * z]) * 16).round().astype(np.int32)
            cv2.fillPoly(lay, [sh(r) for r in outer], 1, shift=4)
            if inner: cv2.fillPoly(lay, [sh(r) for r in inner], 0, shift=4)   # courtyards stay open
            np.maximum(loc, np.where(lay > 0, max(z, 0.5), 0), out=loc)
        ys, xs = slice(max(0, y0), min(H, y1)), slice(max(0, x0), min(W, x1))
        sub = loc[ys.start - y0:ys.stop - y0, xs.start - x0:xs.stop - x0]
        np.maximum(mask[ys, xs], sub, out=mask[ys, xs])
    # Buildings the art draws that OSM lacks: each drawn outline filled at its height.
    opath = sys.argv[sys.argv.index("--occluders") + 1] if "--occluders" in sys.argv else os.path.join(os.path.dirname(os.path.abspath(__file__)), "occluders.json")
    extra = json.load(open(opath))["occluders"] if os.path.exists(opath) else []
    for b in extra:
        ring = np.array(b["outline"], np.float64) / SC - 0.5
        lay = np.zeros((H, W), np.uint8)
        cv2.fillPoly(lay, [(ring * 16).round().astype(np.int32)], 1, shift=4)
        np.maximum(mask, np.where(lay > 0, float(b["height"]), 0), out=mask)
    polys = shapes
    out = np.clip(np.round(mask), 0, 255).astype(np.uint8)
    out[(mask > 0) & (out == 0)] = 1
    Image.fromarray(out).save(f"{md}/occlusion.png", optimize=True)
    json.dump({"path": "map/occlusion.png", "scale": SC, "units": "metres above ground, 1 per grey level, 0 = open ground, clamped at 255",
               "kPxPerMetre": K, "source": "OpenStreetMap buildings (ODbL), heights from height / building:levels / 10 m default, min_height honoured; underground buildings and free-standing roofs left out; plus buildings the art draws that OSM lacks (art/pipeline/occluders.json), filled over their drawn outlines",
               "use": "point (lat, lon, z metres): (x, y) = project(manifest, lat, lon); y -= z * kPxPerMetre; hidden when mask[floor(y / scale)][floor(x / scale)] > z; outside the mask: not hidden"},
              open(f"{md}/occlusion.json", "w"), indent=2)
    print(f"occlusion {W}x{H}, {os.path.getsize(f'{md}/occlusion.png') / 1024:.0f} KB, {len(polys)} buildings and {len(extra)} drawn occluders, {(out > 0).mean() * 100:.0f}% covered")

if __name__ == "__main__":
    main()
