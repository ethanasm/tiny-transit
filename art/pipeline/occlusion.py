"""Occlusion mask for the map: the height above ground of whatever is drawn at each point of the map.

Buildings come from OpenStreetMap with their heights (`height`, else 3.2 m per `building:levels`, else 10 m)
and are extruded in the map's own projection: a point (E, N) at height z metres is drawn at the manifest's
georef of (E, N) moved up by z * kPxPerMetre px. For every map pixel the mask keeps the greatest height of
any building surface drawn there, which is the surface nearest the camera; open ground is 0.

A thing at ground point g and height z (a vehicle roof, say) projects to p = georef(g) - (0, z * k). It is
hidden by a building exactly when mask(p) > z. So a street vehicle is hidden where mask(georef(g)) > 0,
and a 3 m bus shows its roof over a 2 m wall.

Some buildings in the art are not in OpenStreetMap (pier sheds, kiosks, the buildings by the fountain at
the foot of Market). DRAWN below lists them as drawn: each one's outline around everything the art draws
of it, roof and walls, and its height in metres. The outline is filled at that height over the OSM
buildings. A street point inside a building's drawn outline is behind or under it, so a flat fill
hides what an extruded footprint would, except at the foot of a wall, where it also hides a thing
standing just in front that is lower than the building. Where a street runs in front of a wall and its
track is drawn over the wall's foot, the lower wall is a separate outline at height 1: the tunnel band
still fades over it (that counts anything above 0) and street vehicles, tested at 1.5 m, stay in view.
The mask follows the art: if the art is redrawn, trace them again.

Writes MAP_DIR/occlusion.png (8-bit grey, 1 m per level, clamped at 255 m, 1/SCALE of the full map in each
direction: mask pixel (i, j) covers full-map px x in [SCALE*j, SCALE*j+SCALE), y likewise) and
MAP_DIR/occlusion.json describing it.
  occlusion.py MAP_DIR BUILDINGS_OSM.json [--scale 4]"""
import json, math, os, sys
import numpy as np, cv2
from PIL import Image

# Buildings the art draws that OSM lacks: (height m, outline). The outline was traced around the drawn
# building on the z0 tiles in map px and is kept here as the lat/lon each traced point projects from,
# through the manifest's georef, so it follows the art when the map is widened and the px move. A refit of
# the georef can still shift it by a few px: after one, check the outlines against the art again.
# It is not the building's footprint: it is the screen outline, roof and walls, taken back to the ground.
DRAWN = [
    # Brick building with a white roof, by the fountain at the foot of Market
    (10, [(37.794793, -122.393972), (37.7947717, -122.3939861), (37.7947075, -122.3939355), (37.7947609, -122.3938725), (37.7947173, -122.3937771), (37.7947833, -122.3936927), (37.7948918, -122.3938284)]),
    # Brick building with a white roof, by the fountain at the foot of Market: its lower wall, low, as the F runs in front of it
    (1, [(37.7948492, -122.3936083), (37.7948956, -122.3936366), (37.794974, -122.3937087), (37.7948918, -122.3938284), (37.7947833, -122.3936927)]),
    # White-roofed building with grey stripes, by the fountain at the foot of Market
    (8, [(37.7949304, -122.3941438), (37.7949212, -122.3941583), (37.7948115, -122.394073), (37.7949499, -122.3938491), (37.7950392, -122.3939609)]),
    # White-roofed building with grey stripes, by the fountain at the foot of Market: its lower wall, low, as the F runs in front of it
    (1, [(37.7949835, -122.3937947), (37.7950823, -122.3938886), (37.7950392, -122.3939609), (37.7949499, -122.3938491)]),
    # Fountain at the foot of Market, by the two buildings
    (6, [(37.7947962, -122.3939388), (37.7947868, -122.3940012), (37.794774, -122.3940706), (37.7948287, -122.3940537), (37.794879, -122.3940424), (37.7949178, -122.3939796), (37.7949144, -122.3939309), (37.7948777, -122.393885), (37.7948339, -122.3938932)]),
    # Fountain column in the plaza across from the Ferry Building
    (12, [(37.7951465, -122.3944883), (37.7951654, -122.3945119), (37.7952859, -122.3943658), (37.7952607, -122.3943343)]),
    # Low white building on the Embarcadero median, in front of the Ferry Building
    (5, [(37.7949165, -122.39357), (37.7950487, -122.3936982), (37.7951036, -122.3937075), (37.7950935, -122.3936355), (37.7949781, -122.3934912)]),
    # Striped awning across from the Ferry Building: all low, the F runs in front of it
    (1, [(37.7952942, -122.3941536), (37.7954221, -122.3942765), (37.7954586, -122.3942405), (37.795357, -122.3941209), (37.7953162, -122.3941255)]),
    # Kiosk across from the Ferry Building: all low, the F runs in front of it
    (1, [(37.7955102, -122.3943496), (37.7955572, -122.3944009), (37.7955844, -122.3943608), (37.7955395, -122.3943121)]),
    # Row of small buildings on the Embarcadero, south of the foot of Market
    (7, [(37.794207, -122.3929386), (37.7942554, -122.3929881), (37.7942777, -122.3929676), (37.7943144, -122.3930135), (37.7942842, -122.3930574), (37.794327, -122.3931035), (37.7943995, -122.3930161), (37.7943523, -122.3929571), (37.7943114, -122.3929245), (37.7942663, -122.3928681)]),
    # Two small white towers at the plaza's west edge
    (12, [(37.7939868, -122.3939949), (37.7939952, -122.394024), (37.7940342, -122.3940059), (37.7942123, -122.3937835), (37.7941961, -122.3937485), (37.7941452, -122.3937924)]),
    # White hall in the plaza east of the foot of Market
    (8, [(37.7951687, -122.3952505), (37.795147, -122.3953049), (37.7951803, -122.3953949), (37.7952079, -122.3954923), (37.7952508, -122.3954904), (37.7952998, -122.3954145), (37.7952673, -122.3952439), (37.7952054, -122.3952036)]),
    # Low white building beside the white hall
    (6, [(37.7951238, -122.395109), (37.7951704, -122.3951821), (37.7952545, -122.3952205), (37.7953144, -122.3951359), (37.7952517, -122.3950649), (37.7951898, -122.3950246), (37.7951427, -122.3950769)]),
    # Beige building with towers, south of the white hall
    (9, [(37.795327, -122.3951331), (37.795345, -122.3952373), (37.7953356, -122.3952626), (37.7953513, -122.3952823), (37.7953943, -122.3952804), (37.7954632, -122.3951923), (37.7953741, -122.3950808)]),
    # Long pier shed north of the Ferry Building
    (9, [(37.7954268, -122.3928431), (37.7955107, -122.3929481), (37.7955354, -122.3929271), (37.7957922, -122.3924024), (37.7956936, -122.3922791), (37.7956695, -122.3923046)]),
    # White building with an awning beside the pier shed
    (6, [(37.7954359, -122.3925689), (37.7955265, -122.3926414), (37.7956128, -122.3924673), (37.7955385, -122.3923819), (37.7955092, -122.3924194)]),
    # Low white building at the pier shed's north end
    (5, [(37.7956013, -122.3922565), (37.7956827, -122.3923248), (37.7957647, -122.3923792), (37.7958129, -122.392291), (37.7957439, -122.3922121), (37.7957154, -122.3922433), (37.7956493, -122.3921977)]),
    # Small white building on the pier, north of the brick building
    (6, [(37.7958872, -122.3920686), (37.7958759, -122.3921176), (37.7959197, -122.3921464), (37.79601, -122.3920257), (37.7959657, -122.3919629), (37.7959261, -122.3920135)]),
    # White building at the north end of the waterfront art
    (7, [(37.795842, -122.3914632), (37.7958372, -122.3915091), (37.796015, -122.391661), (37.7960928, -122.3915616), (37.7959185, -122.3913733)]),
    # Yellow building at the north end of the waterfront art
    (6, [(37.7956816, -122.3913181), (37.7956923, -122.3913575), (37.7957893, -122.3913528), (37.7958419, -122.3912776), (37.7958209, -122.3912328), (37.7957297, -122.3912486)]),
]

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

# Most OSM building outlines with parts are only envelopes. Filling those to their
# full height would put roofs across open streets (e.g. 38R at the Savings Union
# Bank Building). These outlines have visible, missing sections in the shipped
# art. Recheck against the tiles if the map or source footprints change.
PARTIAL_OUTLINES = {
    ("relation", 3492934),  # 3rd Street garage, between Jessie and Stevenson
    ("way", 151195286),     # Hallidie Building
    ("way", 28240176),      # One Maritime Plaza
}


def with_parts(shapes):
    """Parts override only the ground they cover. Some outlines are only partly mapped."""
    parts = [s for s in shapes if s[4]]
    centres = np.array([s[0][0].mean(0) for s in parts]).reshape(-1, 2)
    for outer, inner, z0, h, part, key in shapes:
        covered = []
        if not part:
            points = np.vstack(outer)
            lo, hi = points.min(0), points.max(0)
            for i in np.flatnonzero(((centres >= lo) & (centres <= hi)).all(1)):
                if any(cv2.pointPolygonTest(r.astype(np.float32), tuple(centres[i]), False) >= 0 for r in outer):
                    covered.append(parts[i][:2])
        if not covered or key in PARTIAL_OUTLINES:
            yield outer, inner, z0, h, covered


def footprint(shape, outer, inner, covered, shift):
    """One horizontal slice. Keep the outline's courtyards and holes in any overriding parts."""
    def fill(bounds, holes):
        layer = np.zeros(shape, np.uint8)
        cv2.fillPoly(layer, [shift(r) for r in bounds], 1, shift=4)
        if holes: cv2.fillPoly(layer, [shift(r) for r in holes], 0, shift=4)
        return layer

    layer = fill(outer, inner)
    # Reserve the entire part. Its extrusion owns any holes, even if the parent omits them.
    for bounds, _ in covered:
        layer[fill(bounds, []) > 0] = 0
    return layer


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
    shapes = []   # (outer rings, inner rings, min height m, height m, is a building:part, OSM key)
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
        if outer: shapes.append((outer, inner, min_height(t), height(t), "building:part" in t, (e["type"], e["id"])))
    mask = np.zeros((H, W), np.float32)
    kk = K / SC; step = 1.0 / max(1.0, kk)   # slices about one mask pixel apart
    polys = list(with_parts(shapes))
    for outer, inner, z0, h, covered in polys:
        if h <= z0: continue
        allp = np.vstack(outer); x0, x1 = int(allp[:, 0].min()) - 1, int(allp[:, 0].max()) + 2
        y0, y1 = int(allp[:, 1].min() - kk * h) - 1, int(allp[:, 1].max()) + 2
        if x1 < 0 or y1 < 0 or x0 >= W or y0 >= H: continue
        loc = np.zeros((y1 - y0, x1 - x0), np.float32)
        for z in np.append(np.arange(z0, h, step), h):   # the last slice is the roof itself
            def shift(r): return ((r - [x0, y0 + kk * z]) * 16).round().astype(np.int32)
            lay = footprint(loc.shape, outer, inner, covered, shift)
            np.maximum(loc, np.where(lay > 0, max(z, 0.5), 0), out=loc)
        ys, xs = slice(max(0, y0), min(H, y1)), slice(max(0, x0), min(W, x1))
        sub = loc[ys.start - y0:ys.stop - y0, xs.start - x0:xs.stop - x0]
        np.maximum(mask[ys, xs], sub, out=mask[ys, xs])
    # Buildings the art draws that OSM lacks: each drawn outline filled at its height.
    for h, ring in DRAWN:
        x, y = P(*np.array(ring, np.float64).T)
        r = np.stack([x, y], 1) / SC - 0.5
        x0, y0 = np.floor(r.min(0)).astype(int) - 1; x1, y1 = np.ceil(r.max(0)).astype(int) + 2
        x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, W), min(y1, H)
        if x0 >= x1 or y0 >= y1: continue
        lay = np.zeros((y1 - y0, x1 - x0), np.uint8)
        cv2.fillPoly(lay, [((r - (x0, y0)) * 16).round().astype(np.int32)], 1, shift=4)
        np.maximum(mask[y0:y1, x0:x1], np.where(lay > 0, float(h), 0), out=mask[y0:y1, x0:x1])
    out = np.clip(np.round(mask), 0, 255).astype(np.uint8)
    out[(mask > 0) & (out == 0)] = 1
    Image.fromarray(out).save(f"{md}/occlusion.png", optimize=True)
    json.dump({"path": "map/occlusion.png", "scale": SC, "units": "metres above ground, 1 per grey level, 0 = open ground, clamped at 255",
               "kPxPerMetre": K, "source": "OpenStreetMap buildings (ODbL), heights from height / building:levels / 10 m default, min_height honoured; underground buildings and free-standing roofs left out; plus buildings the art draws that OSM lacks (DRAWN in art/pipeline/occlusion.py), filled over their drawn outlines",
               "use": "point (lat, lon, z metres): (x, y) = project(manifest, lat, lon); y -= z * kPxPerMetre; hidden when mask[floor(y / scale)][floor(x / scale)] > z; outside the mask: not hidden"},
              open(f"{md}/occlusion.json", "w"), indent=2)
    print(f"occlusion {W}x{H}, {os.path.getsize(f'{md}/occlusion.png') / 1024:.0f} KB, {len(polys)} buildings and {len(DRAWN)} drawn buildings, {(out > 0).mean() * 100:.0f}% covered")

if __name__ == "__main__":
    main()
