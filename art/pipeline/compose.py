"""Join healed frames into one map in a parallel oblique projection.

Each frame's art is mapped through the ground-plane homography (rectify.py) so every frame has the
same scale at every depth, placed at its registered offset, tone matched to what is already on the
canvas (broad tint only, fading into the frame), and pasted along a graph cut through the overlap.
Then the joins are healed with the model, like the seams inside a frame.

usage: compose.py LAYOUT.json OUT_DIR [--no-model] [--base JOIN_DIR]
--base starts from a finished join (its joined.png, valid.npy and canvas.json) and adds LAYOUT's frames to
it, so the joins already healed there are kept and only the new joins are cut and healed.
BASE_KEEP=N (env, canvas px, with --base): a new frame, and the model heal of a join, may replace the base's art only within N px of the
edge of the base's art, so a join cut never reaches into finished art (fixes made on the base stay as they are).
LAYOUT.json: {"frames": [{"name": "c00", "art": "path", "x": X, "y": Y}, ...]} where X, Y place the
frame's target (its rectified origin) on the canvas, in parallel px.
"""
import json, os, sys
import numpy as np
import cv2
import maxflow
from PIL import Image
from scipy.ndimage import gaussian_filter, binary_dilation, binary_erosion

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import rectify
from heal import draw, broad_match, paste, T

Image.MAX_IMAGE_PIXELS = None


def warp(art, H):
    """Warp a frame's art to parallel px. Returns the image, its validity mask and the offset of its
    top-left corner from the frame's target."""
    h, w = art.shape[:2]
    corners = rectify.apply(H, np.array([[0, 0], [w, 0], [0, h], [w, h]], float))
    x0, y0 = np.floor(corners.min(0)).astype(int)
    x1, y1 = np.ceil(corners.max(0)).astype(int)
    Tm = np.array([[1, 0, -x0], [0, 1, -y0], [0, 0, 1]], float) @ H
    out = cv2.warpPerspective(art, Tm, (x1 - x0, y1 - y0), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT)
    m = cv2.warpPerspective(np.ones((h, w), np.uint8) * 255, Tm, (x1 - x0, y1 - y0), flags=cv2.INTER_NEAREST)
    m = binary_erosion(m > 0, iterations=3)          # drop the soft resampled rim
    return out, m, (x0, y0)


def tone_to(new, ref, ov, sigma=200.0, reach=500.0):
    """Correct new's broad tint toward ref where they overlap (ov), fading to no correction about
    `reach` px away from the overlap."""
    ds = 8
    hs, ws = new.shape[0] // ds, new.shape[1] // ds
    sm = lambda a: cv2.resize(a, (ws, hs), interpolation=cv2.INTER_AREA)
    ln = np.log(sm(new.astype(np.float32)) + 8); lr = np.log(sm(ref.astype(np.float32)) + 8)
    m = sm(ov.astype(np.float32))
    dis = np.abs(gaussian_filter(ln - lr, (1, 1, 0))).sum(-1)
    m = (m * np.exp(-(dis / 0.25) ** 2)).astype(np.float32)
    s = sigma / ds
    num = gaussian_filter((lr - ln) * m[..., None], (s, s, 0)); den = gaussian_filter(m, s)[..., None]
    corr = num / np.maximum(den, 1e-4)
    conf = np.clip(gaussian_filter(m, reach / ds)[..., None] / max(gaussian_filter(m, reach / ds).max(), 1e-6) * 3, 0, 1)
    corr = np.clip(corr * conf, -0.3, 0.3).astype(np.float32)
    full = cv2.resize(corr, (new.shape[1], new.shape[0]), interpolation=cv2.INTER_LINEAR)
    return np.clip((new.astype(np.float32) + 8) * np.exp(full) - 8, 0, 255)


def cut(cur, new, cur_ok, new_ok, ds=2, keep=None):
    """Graph cut in the overlap, solved at 1/ds resolution to keep memory down: True where the new frame wins.
    keep: px the new frame must not take (the base's finished art), or None."""
    full = new_ok.shape
    if keep is not None and ds > 1:
        keep = cv2.resize(keep.astype(np.uint8), (full[1] // ds, full[0] // ds), interpolation=cv2.INTER_NEAREST) > 0
    if ds > 1:
        sz = (full[1] // ds, full[0] // ds)
        cur = cv2.resize(cur, sz, interpolation=cv2.INTER_AREA); new = cv2.resize(new.astype(np.float32), sz, interpolation=cv2.INTER_AREA)
        cur_ok = cv2.resize(cur_ok.astype(np.uint8), sz, interpolation=cv2.INTER_NEAREST) > 0
        new_ok0 = new_ok
        new_ok = cv2.resize(new_ok.astype(np.uint8), sz, interpolation=cv2.INTER_NEAREST) > 0
    both = cur_ok & new_ok
    d = np.abs(gaussian_filter(cur.astype(np.float32) - new, (1, 1, 0))).sum(-1) + 3.0
    g = maxflow.Graph[float]()
    ids = g.add_grid_nodes(d.shape)
    g.add_grid_edges(ids, weights=np.where(both, d, 1e6), symmetric=True)
    src = new_ok & ~cur_ok
    snk = cur_ok & ~new_ok
    # Keep the cut off the new frame's own rim and off the canvas rim.
    snk |= cur_ok & ~binary_erosion(new_ok, iterations=40 // ds)
    if keep is not None:
        snk |= keep & cur_ok
    src |= new_ok & ~binary_erosion(cur_ok, iterations=40 // ds) & ~snk
    g.add_grid_tedges(ids, np.where(src, 1e9, 0), np.where(snk, 1e9, 0))
    g.maxflow()
    take = ~g.get_grid_segments(ids) & new_ok
    if ds > 1:
        take = cv2.resize(take.astype(np.uint8), (full[1], full[0]), interpolation=cv2.INTER_NEAREST) > 0
        take &= new_ok0
    return take


def main():
    lay = json.load(open(sys.argv[1])); outd = sys.argv[2]; use_model = "--no-model" not in sys.argv
    os.makedirs(f"{outd}/heal", exist_ok=True)
    H = rectify.H_frame_to_par()
    warped = []
    if "--base" in sys.argv:
        bd = sys.argv[sys.argv.index("--base") + 1]; bc = json.load(open(f"{bd}/canvas.json"))
        warped.append(({"name": "base", "x": bc["x0"], "y": bc["y0"]}, np.asarray(Image.open(f"{bd}/joined.png").convert("RGB")),
                       np.load(f"{bd}/valid.npy"), bc["x0"], bc["y0"]))
    for f in lay["frames"]:
        art = np.asarray(Image.open(f["art"]).convert("RGB"))
        w, m, (ox, oy) = warp(art, H)
        warped.append((f, w, m, int(round(f["x"])) + ox, int(round(f["y"])) + oy))
    X0 = min(p[3] for p in warped); Y0 = min(p[4] for p in warped)
    X1 = max(p[3] + p[1].shape[1] for p in warped); Y1 = max(p[4] + p[1].shape[0] for p in warped)
    W, Hh = X1 - X0, Y1 - Y0
    print(f"canvas {W} x {Hh}", flush=True)
    canvas = np.zeros((Hh, W, 3), np.uint8); ok = np.zeros((Hh, W), bool); lab = np.full((Hh, W), -1, np.int16)
    KEEP = int(os.environ.get("BASE_KEEP", 0)) if "--base" in sys.argv else 0
    base_deep = None          # base px farther than KEEP from the edge of the base's art: never replaced
    cut_pts = []          # (x, y, colour difference 0-255) along every cut, to judge which joins need healing
    for k, (f, w, m, x, y) in enumerate(warped):
        x -= X0; y -= Y0; h, ww = m.shape
        sl = (slice(y, y + h), slice(x, x + ww))
        c_ok = ok[sl]
        if KEEP and k == 0:
            # distance to the nearest px without base art; the canvas border counts as art going on
            pad = cv2.copyMakeBorder(m.astype(np.uint8), 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=1)
            base_deep = np.zeros((Hh, W), bool)
            base_deep[sl] = cv2.distanceTransform(pad, cv2.DIST_L2, 5)[1:-1, 1:-1] > KEEP
        if c_ok.any():
            ov = c_ok & m
            new = tone_to(w, canvas[sl], ov)
            take = cut(canvas[sl], new, c_ok, m, keep=None if base_deep is None else base_deep[sl])
            if base_deep is not None:
                take &= ~base_deep[sl]
            edge = take ^ binary_erosion(take, iterations=1)
            edge &= c_ok & binary_erosion(m, iterations=2)
            ey, ex = np.nonzero(edge)
            diff = np.abs(gaussian_filter(canvas[sl].astype(np.float32) - new, (1.5, 1.5, 0))).mean(-1)
            cut_pts.append(np.c_[ex + x, ey + y, diff[ey, ex]])
        else:
            new = w.astype(np.float32); take = m
        mm = gaussian_filter(take.astype(np.float32), 1.0)[..., None]
        blended = canvas[sl] * (1 - mm) + new * mm
        canvas[sl] = np.where((m | c_ok)[..., None], np.clip(blended + 0.5, 0, 255), 0).astype(np.uint8)
        lab[sl][take] = k
        ok[sl] |= m
        print(f"placed {f['name']}", flush=True)
    meta = [{"name": f["name"], "x": int(f["x"]) - int(X0), "y": int(f["y"]) - int(Y0)} for f, *_ in warped]
    del warped; import gc; gc.collect()   # the model runs below while this process waits: keep it small
    Image.fromarray(canvas).save(f"{outd}/joined_raw.png")
    np.save(f"{outd}/labels.npy", lab); np.save(f"{outd}/valid.npy", ok)
    cut_pts = np.concatenate(cut_pts) if cut_pts else np.zeros((0, 3))
    np.save(f"{outd}/cut_pts.npy", cut_pts)
    SKIP = float(os.environ.get("JOIN_SKIP", 9))
    # Heal the joins: windows every 560 px along each join.
    seam = np.zeros_like(ok)
    seam[:, 1:] |= (lab[:, 1:] != lab[:, :-1]) & (lab[:, 1:] >= 0) & (lab[:, :-1] >= 0)
    seam[1:, :] |= (lab[1:, :] != lab[:-1, :]) & (lab[1:, :] >= 0) & (lab[:-1, :] >= 0)
    ys, xs = np.nonzero(seam)
    cents = []
    if len(xs):
        order = np.lexsort((xs, ys // 560))
        for x, y in zip(xs[order], ys[order]):
            if all(abs(x - cx) > 520 or abs(y - cy) > 520 for cx, cy in cents):
                cents.append((int(x), int(y)))
    print(f"{len(cents)} join windows", flush=True)
    if not use_model:
        Image.fromarray(canvas).save(f"{outd}/joined.png")
        cents = []
    seam = binary_dilation(seam, iterations=24) if cents else seam
    cur = canvas
    for i, (cx, cy) in enumerate(cents):
        x0 = min(max(cx - T // 2, 0), W - T); y0 = min(max(cy - T // 2, 0), Hh - T)
        okw = ok[y0:y0 + T, x0:x0 + T]
        if okw.mean() < 0.9:
            continue          # mostly off the art (map edge); the crop trims it anyway
        near = (np.abs(cut_pts[:, 0] - cx) < 300) & (np.abs(cut_pts[:, 1] - cy) < 300)
        score = float(np.percentile(cut_pts[near, 2], 75)) if near.any() else 0.0
        if score < SKIP:
            print(f"window {i}: cut agrees ({score:.1f}), skipped", flush=True)
            continue
        inp, out = f"{outd}/heal/in_{i:03d}.png", f"{outd}/heal/out_{i:03d}.png"
        if not os.path.exists(inp):
            Image.fromarray(cur[y0:y0 + T, x0:x0 + T]).save(inp)
        if use_model:
            draw(os.path.abspath(inp), os.path.abspath(out))
        if not os.path.exists(out):
            continue
        new = np.asarray(Image.open(out).convert("RGB").resize((T, T)), np.float32)
        old = cur[y0:y0 + T, x0:x0 + T].astype(np.float32)
        new = broad_match(new, old)
        win, _ = paste(old, new, seam[y0:y0 + T, x0:x0 + T] & okw, (False,) * 4,
                       keep=None if base_deep is None else base_deep[y0:y0 + T, x0:x0 + T])
        cur[y0:y0 + T, x0:x0 + T] = np.where(okw[..., None], np.clip(win + 0.5, 0, 255), old).astype(np.uint8)
    if cents:
        Image.fromarray(cur).save(f"{outd}/joined.png")
    json.dump({"x0": int(X0), "y0": int(Y0), "w": int(W), "h": int(Hh), "frames": meta}, open(f"{outd}/canvas.json", "w"), indent=1)


if __name__ == "__main__":
    main()
