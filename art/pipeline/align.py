"""Check (and optionally fix) how well the drawn streets sit on the real ones.

Real streets: every OSM lane in shared/data/lanes.json drawn 3.3 m wide, projected with the manifest's
georef. Drawn streets: flat neutral grey asphalt or red transit paint in the art. In windows of about
50 m, the shift that best lines the two up (normalised cross-correlation, +-12 m search) is the local
error of the art. Junctions (OSM nodes shared by differently named roads) read the error there.

  align.py MAP_DIR OUT_DIR            measure only: residuals at junctions, vector plot
  align.py MAP_DIR OUT_DIR --warp     also warp the art so drawn streets land on OSM, re-measure,
                                      and write OUT_DIR/warped.png (cut tiles from it with final.py --from)
"""
import json, math, os, sys
import numpy as np, cv2
from PIL import Image
from scipy.ndimage import gaussian_filter, median_filter
Image.MAX_IMAGE_PIXELS = None
REPO = os.environ.get("TT_REPO", os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
M_LAT, M_LON = 110540, 111320


def load(md):
    m = json.load(open(f"{md}/manifest.json")); T = m["tileSize"]; lv = m["levels"][0]
    full = np.zeros((m["height"], m["width"], 3), np.uint8)
    for r in range(lv["rows"]):
        for c in range(lv["cols"]):
            t = np.asarray(Image.open(f"{md}/z0/{c}_{r}.jpg").convert("RGB"))
            full[r * T:r * T + t.shape[0], c * T:c * T + t.shape[1]] = t
    return m, full


def projector(m):
    o, g = m["origin"], m["georef"]; cl = math.cos(math.radians(o["lat"]))
    def P(lat, lon):
        e = (np.asarray(lon) - o["lon"]) * M_LON * cl; n = (np.asarray(lat) - o["lat"]) * M_LAT
        return g[0] * e + g[1] * n + g[2], g[3] * e + g[4] * n + g[5]
    A = np.array([[g[0], g[1]], [g[3], g[4]]]); Ai = np.linalg.inv(A)
    return P, Ai


def osm_mask(m, P):
    ppm = m["pxPerMetre"]; W, H = m["width"], m["height"]
    mk = np.zeros((H, W), np.uint8)
    for L in json.load(open(f"{REPO}/shared/data/lanes.json"))["lanes"]:
        p = np.array(L["points"]); x, y = P(p[:, 0], p[:, 1])
        cv2.polylines(mk, [np.stack([x, y], 1).round().astype(np.int32)], False, 1, max(1, int(round(3.3 * ppm))))
    return mk


def art_mask(a):
    a = a.astype(np.int16); mx, mn = a.max(-1), a.min(-1)
    grey = ((mx - mn) < 16) & (mx > 95) & (mx < 200)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    red = (r > 140) & (r - g > 50) & (r - b > 50)
    return (grey | red).astype(np.uint8)


def measure(art_m, osm_m, ppm, win_m=50, step_m=25, search_m=12):
    WIN, STEP, R = int(win_m * ppm), int(step_m * ppm), int(search_m * ppm)
    H, W = osm_m.shape
    A = gaussian_filter(art_m.astype(np.float32), 1.5); O = gaussian_filter(osm_m.astype(np.float32), 1.5)
    out = []
    for y0 in range(0, H - WIN, STEP):
        for x0 in range(0, W - WIN, STEP):
            t = O[y0:y0 + WIN, x0:x0 + WIN]
            frac = (osm_m[y0:y0 + WIN, x0:x0 + WIN] > 0).mean()
            if frac < 0.06: continue
            src = A[max(0, y0 - R):y0 + WIN + R, max(0, x0 - R):x0 + WIN + R]
            src = cv2.copyMakeBorder(src, R - (y0 - max(0, y0 - R)), max(0, y0 + WIN + R - H), R - (x0 - max(0, x0 - R)), max(0, x0 + WIN + R - W), cv2.BORDER_CONSTANT, value=0)
            sc = cv2.matchTemplate(src, t, cv2.TM_CCOEFF_NORMED)
            iy, ix = np.unravel_index(sc.argmax(), sc.shape); best = sc[iy, ix]
            # confidence: peak against the 90th percentile away from the peak, and both axes constrained
            sc2 = sc.copy(); sc2[max(0, iy - 6):iy + 7, max(0, ix - 6):ix + 7] = -1
            conf = best - np.percentile(sc2, 90)
            out.append((x0 + WIN / 2, y0 + WIN / 2, ix - R, iy - R, best, conf, sc[R, R]))
    return np.array(out)


def junctions(P):
    d = json.load(open(f"{REPO}/tools/osm/cache/overpass.json"))["elements"]
    nodes = {e["id"]: (e["lat"], e["lon"]) for e in d if e["type"] == "node"}
    names = {}
    for e in d:
        if e["type"] != "way" or "highway" not in e.get("tags", {}): continue
        nm = e["tags"].get("name", f"way{e['id']}")
        for n in e["nodes"]: names.setdefault(n, set()).add(nm)
    js = [nodes[n] for n, s in names.items() if len(s) >= 2 and n in nodes]
    return np.array(js)


def field(vec, shape, ppm, sigma_m=40, min_conf=0.08):
    """Smooth displacement field (drawn minus real, px) from confident window vectors."""
    H, W = shape; g = int(10 * ppm)   # 10 m grid
    gh, gw = H // g + 2, W // g + 2
    num = np.zeros((gh, gw, 2)); den = np.zeros((gh, gw))
    ok = vec[:, 5] > min_conf
    for x, y, dx, dy, best, conf, _ in vec[ok]:
        j, i = int(round(x / g)), int(round(y / g)); w = conf * best
        num[i, j] += w * np.array([dx, dy]); den[i, j] += w
    s = sigma_m / 10
    num = np.stack([gaussian_filter(num[..., k], s) for k in range(2)], -1); den = gaussian_filter(den, s)
    f = num / np.maximum(den, 1e-6)[..., None]
    f[den < 1e-3] = 0
    return f, g


def residuals_at(pts_xy, vec, ppm, Ai, min_conf=0.08):
    """Error at points from the nearest confident windows (inverse-distance, 30 m), in metres E/N."""
    ok = vec[vec[:, 5] > min_conf]; out = []
    for x, y in pts_xy:
        d = np.hypot(ok[:, 0] - x, ok[:, 1] - y); near = d < 30 * ppm
        if near.sum() == 0: continue
        w = 1 / (d[near] + 5 * ppm)
        dx, dy = (ok[near, 2] * w).sum() / w.sum(), (ok[near, 3] * w).sum() / w.sum()
        e, n = Ai @ np.array([dx, dy])
        out.append((x, y, e, n, math.hypot(e, n)))
    return np.array(out)


def plot(art, vec, res, outp, scale=0.25, min_conf=0.08):
    im = cv2.resize(art, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)[..., ::-1].copy()
    for x, y, dx, dy, best, conf, _ in vec:
        c = (0, 200, 0) if conf > min_conf else (160, 160, 160)
        p0 = (int(x * scale), int(y * scale)); cv2.arrowedLine(im, p0, (int((x + 4 * dx) * scale), int((y + 4 * dy) * scale)), c, 1, tipLength=0.3)
    for x, y, e, n, d in res:
        c = (0, 0, 255) if d > 3 else (255, 120, 0)
        cv2.circle(im, (int(x * scale), int(y * scale)), 3, c, -1)
    cv2.imwrite(outp, im, [cv2.IMWRITE_JPEG_QUALITY, 85])


def report(tag, res):
    d = res[:, 4]
    s = f"{tag}: {len(d)} junctions, mean {d.mean():.1f} m, median {np.median(d):.1f} m, p90 {np.percentile(d, 90):.1f} m, max {d.max():.1f} m, over 3 m: {(d > 3).mean() * 100:.0f}%"
    print(s, flush=True); return s


def main():
    md, od = sys.argv[1], sys.argv[2]; os.makedirs(od, exist_ok=True); warp = "--warp" in sys.argv
    m, art = load(md); P, Ai = projector(m); ppm = m["pxPerMetre"]
    om = osm_mask(m, P); am = art_mask(art)
    bm = None
    if "--bmask" in sys.argv:   # building volumes (as occlusion.py extrudes them): no street is visible there, and grey roofs are not road
        bm = cv2.imread(sys.argv[sys.argv.index("--bmask") + 1], 0) > 0
        om[bm] = 0; am[bm] = 0
    J = junctions(P); jx, jy = P(J[:, 0], J[:, 1]); H, W = om.shape
    inside = (jx > 0) & (jx < W) & (jy > 0) & (jy < H)
    if bm is not None: inside[inside] &= ~bm[jy[inside].astype(int), jx[inside].astype(int)]
    jxy = np.stack([jx[inside], jy[inside]], 1)
    vec = measure(am, om, ppm); np.save(f"{od}/vectors.npy", vec)
    res = residuals_at(jxy, vec, ppm, Ai); np.save(f"{od}/junction_res.npy", res)
    lines = [report("before", res)]
    plot(art, vec, res, f"{od}/vectors.jpg")
    if warp:
        f, g = field(vec, om.shape, ppm)
        yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
        fx = cv2.resize(f[..., 0].astype(np.float32), None, fx=g, fy=g, interpolation=cv2.INTER_LINEAR)[:H, :W]
        fy = cv2.resize(f[..., 1].astype(np.float32), None, fx=g, fy=g, interpolation=cv2.INTER_LINEAR)[:H, :W]
        # the field is sampled at grid nodes i*g; resize puts node i at pixel i*g + (g-1)/2, close enough at 10 m
        out = np.empty_like(art)
        for y0 in range(0, H, 2048):   # cv2.remap is limited to 32767 px per side
            y1 = min(H, y0 + 2048); lo = max(0, y0 - 200); hi = min(H, y1 + 200)
            out[y0:y1] = cv2.remap(art[lo:hi], xx[y0:y1] + fx[y0:y1], yy[y0:y1] + fy[y0:y1] - lo, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        Image.fromarray(out).save(f"{od}/warped.png")
        am2 = art_mask(out)
        if bm is not None: am2[bm] = 0
        vec2 = measure(am2, om, ppm); np.save(f"{od}/vectors_after.npy", vec2)
        res2 = residuals_at(jxy, vec2, ppm, Ai); np.save(f"{od}/junction_res_after.npy", res2)
        lines.append(report("after warp", res2))
        plot(out, vec2, res2, f"{od}/vectors_after.jpg")
        print(f"field: |d| mean {np.hypot(fx, fy).mean() / ppm:.1f} m, max {np.hypot(fx, fy).max() / ppm:.1f} m")
    open(f"{od}/report.txt", "w").write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
