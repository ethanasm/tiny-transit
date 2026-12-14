"""From the joined canvas to map tiles and a manifest.

1. Fit the georeference from the frame targets (georef.py). k (px per metre of height) is the fitted value
   by default (--k fit); the camera's own value, S * sin(tilt), is --k theory. OSM roofs agree with the fit.
2. Flatten: every output pixel (X, Yf) is a ground point (E, N) by the affine; it is read from the canvas
   at Y = Yf - k * (h_ground(E, N) - h_ref). Ground then sits where one affine says, hills included.
3. Crop to the largest rectangle the art fills completely, scale by F, cut z0/z1/z2 JPEG tiles of 512 px.
   With --shape hull the map is the bounding box of the art instead: what the art does not fill is painted
   in the fog colour with a soft edge, and extent.json lists the rectangles the art does fill.
usage: final.py JOIN_DIR OUT_MAP_DIR [--F 0.6] [--q 72] [--k fit|theory|NUMBER] [--layout LAYOUT.json] [--shape rect|hull]
       [--rects N] [--least FRACTION]   (hull: at most N rectangles in extent.json, each at least FRACTION of the art; default 4, 0.02)
       [--dem DEM.json] [--href METRES] [--match OLD_MANIFEST --pad-left PX] [--keep-rects OLD_EXTENT [--big FRACTION]] [--dry]
       (--href: the height the relief is flattened to, default the median ground height; --match: crop so the georef is
       OLD_MANIFEST's with x grown by PX output px; --keep-rects: keep OLD_EXTENT's rectangles, shifted by PX, and cover
       only the rest; --big: a new rectangle smaller than FRACTION of that rest is kept only if it touches a kept one;
       --dry: print the size and georef and stop)
"""
import json, math, os, sys
import numpy as np
import cv2
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import georef

Image.MAX_IMAGE_PIXELS = None
TILE = 512


def arg(name, default):
    return (str if default is None else type(default))(sys.argv[sys.argv.index(name) + 1]) if name in sys.argv else default


def main():
    jd, outd = sys.argv[1], sys.argv[2]
    F, Q = arg("--F", 0.6), arg("--q", 72)
    global KMODE; KMODE = arg("--k", "fit")
    cv = json.load(open(f"{jd}/canvas.json"))
    lay = json.load(open(arg("--layout", "map/layout.json"))); SHAPE = arg("--shape", "rect")
    for f in lay["frames"]:
        f["x"] -= cv["x0"]; f["y"] -= cv["y0"]            # canvas px
    tg = georef.targets()
    origin = tg["c07"][:2]
    fit = georef.fit(lay, origin)
    ax, ay = fit["ax"], fit["ay"]
    S = math.hypot(ax[0], ax[1]); along = math.hypot(ay[0], ay[1])
    # k: px of upward shift per metre of height. Theory for a 45 deg tilt says k = along, but the fitted value
    # (from the targets' ground heights) is about 10% lower, and OSM building roofs (LiDAR heights) against the
    # photo agree with the fitted value, not the theory (georef_check.py). So use the fit unless told otherwise.
    k = along if KMODE == "theory" else (fit["k"] if KMODE == "fit" else float(KMODE))
    # Refit Y with k fixed, so the affine and the flattening agree.
    names = fit["names"]
    E = np.array([georef.to_en(origin, tg[n][0], tg[n][1]) for n in names]); h = np.array([tg[n][2] for n in names])
    P = {f["name"]: (f["x"], f["y"]) for f in lay["frames"]}
    Y = np.array([P[n][1] for n in names]) + k * h
    ay, *_ = np.linalg.lstsq(np.c_[E, np.ones(len(names))], Y, rcond=None)
    ry = np.c_[E, np.ones(len(names))] @ ay - Y
    print(f"S across {S:.3f} px/m, along {along:.3f}, fitted k {fit['k']:.2f} -> using {k:.2f}; "
          f"target residual rms x {np.sqrt((fit['rx']**2).mean()):.1f} y {np.sqrt((ry**2).mean()):.1f} px "
          f"(max {np.abs(fit['rx']).max():.0f}, {np.abs(ry).max():.0f})")
    A = np.array([[ax[0], ax[1]], [ay[0], ay[1]]]); b = np.array([ax[2], ay[2]]); Ainv = np.linalg.inv(A)
    dem = georef.Dem(arg("--dem", "map/dem.json"))
    # Ground height on a coarse grid of the flattened canvas, then interpolated per pixel.
    valid = np.load(f"{jd}/valid.npy", mmap_mode="r")
    Hc, Wc = valid.shape
    g = 64
    gy, gx = np.mgrid[0:Hc + g:g, 0:Wc + g:g].astype(np.float64)
    en = np.stack([gx.ravel() - b[0], gy.ravel() - b[1]]) .T @ Ainv.T
    lat = origin[0] + en[:, 1] / georef.M_LAT
    lon = origin[1] + en[:, 0] / (georef.M_LON * math.cos(math.radians(origin[0])))
    hg = dem.at_latlon(lat, lon).reshape(gx.shape)
    href = float(np.median(hg))
    if arg("--href", None) is not None:
        href = float(arg("--href", None))   # the height the last map was flattened to: it moves every pixel, so keep it
    print(f"href {href:.6f} m")
    shift = (k * (hg - href)).astype(np.float32)        # canvas Y = flattened Y - shift
    print(f"relief shift {shift.min():.0f}..{shift.max():.0f} px")
    # Validity in flattened coordinates (coarse), to find the filled rectangle.
    small = 8
    vs = np.asarray(Image.fromarray(np.asarray(valid, np.uint8) * 255).reduce(small)) > 250
    sh_s = cv2.resize(shift, (vs.shape[1], vs.shape[0]), interpolation=cv2.INTER_LINEAR) / small
    yy, xx = np.mgrid[:vs.shape[0], :vs.shape[1]].astype(np.float32)
    vf = cv2.remap(vs.astype(np.uint8), xx, yy - sh_s, cv2.INTER_NEAREST, borderValue=0) > 0
    if SHAPE == "hull":
        yv, xv = np.nonzero(vf); x0, y0, x1, y1 = xv.min(), yv.min(), xv.max() + 1, yv.max() + 1
    else:
        x0, y0, x1, y1 = largest_rect(vf)
    x0, y0, x1, y1 = [int(v) * small for v in (x0, y0, x1, y1)]
    x0 += 16; y0 += 16; x1 -= 16; y1 -= 16
    MATCH = arg("--match", None)
    if MATCH:
        # Crop so the georef is the old map's with its x offset grown by --pad-left output px: the art already tiled
        # keeps its exact place (and, with a pad that is a whole number of tiles and of F's resampling period, its
        # exact z0 pixels), and only the new ground to the west and the size change.
        old = json.load(open(MATCH)); pad = float(arg("--pad-left", 0))
        og = old["georef"]
        x0 = int(round(b[0] - (og[2] + pad) / F)); y0 = int(round(b[1] - k * href - og[5] / F))
        x1 = x0 + int(round((old["width"] + pad) / F)); y1 = y0 + int(round(old["height"] / F))
        print(f"matched to {MATCH} with {pad:.0f} px on the left")
    print(f"filled rectangle (canvas px) x {x0}..{x1}, y {y0}..{y1}: {x1 - x0} x {y1 - y0}")
    if "--dry" in sys.argv:
        Wd, Hd = int(round((x1 - x0) * F)), int(round((y1 - y0) * F))
        print("dry run: size", Wd, Hd, "georef", [round(v, 5) for v in
              [F * A[0, 0], F * A[0, 1], F * (b[0] - x0), F * A[1, 0], F * A[1, 1], F * (b[1] - k * href - y0)]])
        return
    # Remap in bands at native resolution, then scale by F.
    canvas = np.asarray(Image.open(f"{jd}/joined.png").convert("RGB"))
    Wo, Ho = int(round((x1 - x0) * F)), int(round((y1 - y0) * F))
    out = np.zeros((Ho, Wo, 3), np.uint8)
    band = 1024
    for yo in range(0, Ho, band):
        hb = min(band, Ho - yo)
        ys_nat = np.arange(int(yo / F), int((yo + hb) / F) + 2) + y0
        xs_nat = np.arange(x0, x1 + 2)
        X, Yf = np.meshgrid(xs_nat.astype(np.float32), ys_nat.astype(np.float32))
        sh = cv2.remap(shift, X / g, Yf / g, cv2.INTER_LINEAR)
        sy = Yf - sh
        lo = max(0, int(sy.min()) - 4); hi = min(canvas.shape[0], int(sy.max()) + 5)
        nat = cv2.remap(canvas[lo:hi], X, sy - lo, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        sc = cv2.resize(nat, (int(round(nat.shape[1] * F)), int(round(nat.shape[0] * F))), interpolation=cv2.INTER_AREA)
        out[yo:yo + hb] = sc[:hb, :Wo]
    del canvas
    rects = None
    if SHAPE == "hull":
        # Where the art is, in output px: the coarse flattened validity, cropped and scaled. Paint the rest fog,
        # with the art fading out over its last ~40 px so no hard edge or half-drawn rim shows.
        from scipy.ndimage import binary_erosion, gaussian_filter
        # the crop can start left of or above the canvas (--match --pad-left): a negative slice start would wrap, so pad
        sx0, sy0, sx1, sy1 = x0 // small, y0 // small, x1 // small + 1, y1 // small + 1
        vpad = np.zeros((sy1 - sy0, sx1 - sx0), np.uint8)
        cx0, cy0 = max(sx0, 0), max(sy0, 0); cx1, cy1 = min(sx1, vf.shape[1]), min(sy1, vf.shape[0])
        vpad[cy0 - sy0:cy1 - sy0, cx0 - sx0:cx1 - sx0] = vf[cy0:cy1, cx0:cx1]
        vo = cv2.resize(vpad, (Wo, Ho), interpolation=cv2.INTER_NEAREST) > 0
        q = 4; vq = vo[::q, ::q]
        aq = gaussian_filter(binary_erosion(vq, iterations=max(1, 44 // q)).astype(np.float32), 16 / q)
        FOG = np.array([0xea, 0xee, 0xf3], np.float32)   # the page's fog colour: change with BASE in web/src/map/fog.ts
        for yo in range(0, Ho, band):
            a = cv2.resize(aq[yo // q:(yo + band) // q + 1], (Wo, min(band, Ho - yo) + q), interpolation=cv2.INTER_LINEAR)[:min(band, Ho - yo), :, None]
            out[yo:yo + band] = np.clip(out[yo:yo + band] * a + FOG * (1 - a) + 0.5, 0, 255).astype(np.uint8)
        inner = binary_erosion(vq, iterations=max(1, 44 // q))
        rects = []
        KEEP = arg("--keep-rects", None)
        if KEEP:
            # keep the last map's rectangles where they were (shifted by --pad-left) and cover only the new art with new
            # ones, so a rectangle something else is pinned to (tools/gtfs/extent.test.ts) does not move
            pad = int(round(float(arg("--pad-left", 0))))
            rects = [[r[0] + pad, r[1], r[2] + pad, r[3]] for r in json.load(open(KEEP))["rects"]]
            for x0r, y0r, x1r, y1r in rects:
                inner[y0r // q:-(-y1r // q), x0r // q:-(-x1r // q)] = False
        new = [[int(v * q) for v in r] for r in cover_rects(inner, most=arg("--rects", 4), least=arg("--least", 0.02))]
        rects += attached(new, arg("--big", 0.003) * inner.sum() * q * q) if KEEP else new
        print("art rectangles (map px):", rects)
    os.makedirs(outd, exist_ok=True)
    Image.fromarray(out).reduce(8).save(f"{outd}/../map_overview.jpg", quality=85)
    levels = []
    img = Image.fromarray(out)
    for z, scale in enumerate([1.0, 0.5, 0.25]):
        im = img if z == 0 else img.resize((round(Wo * scale), round(Ho * scale)), Image.LANCZOS)
        cols, rows = math.ceil(im.width / TILE), math.ceil(im.height / TILE)
        d = f"{outd}/z{z}"; os.makedirs(d, exist_ok=True)
        for f in os.listdir(d):
            os.remove(f"{d}/{f}")
        for r in range(rows):
            for c in range(cols):
                im.crop((c * TILE, r * TILE, min((c + 1) * TILE, im.width), min((r + 1) * TILE, im.height))).save(
                    f"{d}/{c}_{r}.jpg", quality=Q, optimize=True, progressive=True, subsampling="4:2:0")
        levels.append({"scale": scale, "cols": cols, "rows": rows, "path": f"map/z{z}/{{col}}_{{row}}.jpg"})
    # Georef in output px: out = F * (canvas_flat - (x0, y0)).
    geo = [F * A[0, 0], F * A[0, 1], F * (b[0] - x0), F * A[1, 0], F * A[1, 1], F * (b[1] - k * href - y0)]
    man = {"width": Wo, "height": Ho, "tileSize": TILE, "levels": levels,
           "origin": {"lat": round(origin[0], 6), "lon": round(origin[1], 6)},
           "georef": [round(v, 5) for v in geo], "pxPerMetre": round(F * S, 4),
           "note": "Market St corridor, the bay to Castro, and SoMa to 4th & King. Art redrawn from Google Earth imagery (credit: Google Earth). "
                   "Parallel oblique view, heading 225.3, tilt 45; ground relief flattened so one affine holds."}
    json.dump(man, open(f"{outd}/manifest.json", "w"), indent=2)
    if rects is not None:
        json.dump({"rects": rects, "units": "full-map px, [x0, y0, x1, y1]: the rectangles the art fills; the rest of the map is fog colour"},
                  open(f"{outd}/extent.json", "w"), indent=2)
    # not served: the height scale the occlusion mask needs (px of upward shift per metre of height, full-res map px)
    json.dump({"kPxPerMetre": round(F * k, 4), "F": F}, open(f"{outd}/geom.json", "w"), indent=2)
    tot = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(outd) for f in fs)
    print(f"map {Wo} x {Ho}, levels {[(l['cols'], l['rows']) for l in levels]}, total {tot / 1e6:.1f} MB")
    for z in range(3):
        zt = sum(os.path.getsize(f"{outd}/z{z}/{f}") for f in os.listdir(f"{outd}/z{z}"))
        print(f"  z{z}: {zt / 1e6:.1f} MB")


def attached(new, big):
    """The new rectangles worth keeping beside the last map's: each one of at least `big` px, and each smaller one
    that shares an edge with one kept. A small one on its own is a sliver of the old art's ragged rim, which the
    last map left to the fog on purpose; one touching new art fills a gap the page would fog over."""
    def touch(a, b):
        return ((a[2] == b[0] or b[2] == a[0]) and a[1] < b[3] and b[1] < a[3]) or \
               ((a[3] == b[1] or b[3] == a[1]) and a[0] < b[2] and b[0] < a[2])
    keep = [r for r in new if (r[2] - r[0]) * (r[3] - r[1]) >= big]
    grown = True
    while grown:
        grown = False
        for r in new:
            if r not in keep and any(touch(r, k) for k in keep):
                keep.append(r); grown = True
    return [r for r in new if r in keep]


def cover_rects(m, most=4, least=0.02):
    """A few large rectangles that lie inside the True area of m: the largest, then the largest of what is left,
    until a rectangle adds less than `least` of the area. Returns [x0, y0, x1, y1] lists."""
    m = m.copy(); total = m.sum(); out = []
    for _ in range(most):
        x0, y0, x1, y1 = largest_rect(m)
        if (x1 - x0) * (y1 - y0) < least * total: break
        out.append([x0, y0, x1, y1]); m[y0:y1, x0:x1] = False
    return out


def largest_rect(m):
    """Largest axis-aligned all-True rectangle in a bool mask (histogram method). Returns x0, y0, x1, y1."""
    h, w = m.shape
    heights = np.zeros(w, int); best = (0, 0, 0, 0, 0)
    for y in range(h):
        heights = np.where(m[y], heights + 1, 0)
        stack = []
        for x in range(w + 1):
            cur = heights[x] if x < w else 0
            start = x
            while stack and stack[-1][1] >= cur:
                s, hh = stack.pop()
                area = hh * (x - s)
                if area > best[0]:
                    best = (area, s, y - hh + 1, x, y + 1)
                start = s
            stack.append((start, cur))
    return best[1], best[2], best[3], best[4]


if __name__ == "__main__":
    main()
