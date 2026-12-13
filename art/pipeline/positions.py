"""Place frames on one parallel-projection canvas.

Pairwise offsets between overlapping frames come from SIFT matches on the Google Earth photos, mapped
through the rectifying homography (so a pair differs by a pure translation); a least-squares solve over
all pairs gives each frame's target position, with c00's target at (0, 0).

Frames are the spine (c00..) from spine/captures.json and every capture list given after the output path
(default side/captures.json) whose photo exists. Pairs are the frames whose ground footprints overlap.
--fixed LAYOUT.json keeps the frames placed there exactly where they are and solves only the others
(used to add frames to a join that is already healed).
usage: positions.py [OUT.json] [CAPTURES.json ...] [--fixed LAYOUT.json] [--only NAME,NAME,...]"""
import json, math, os, sys, numpy as np, cv2
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import rectify

CROP = (0, 98, 3136, 3130)
H = rectify.H_frame_to_par()
args = [a for a in sys.argv[1:]]
def opt(name):
    if name in args:
        i = args.index(name); v = args[i + 1]; del args[i:i + 2]; return v
fixed_path = opt("--fixed"); only = opt("--only")
OUT = args[0] if args else "map/layout.json"
lists = args[1:] or ["side/captures.json"]
src, where = {}, {}          # name -> photo path (and whether to crop), name -> (lat, lon)
for c in json.load(open("spine/captures.json"))["caps"]:
    n = f"c{c['i']:02d}"; src[n] = (f"spine/{n}/raw.png", False); where[n] = (c["lat"], c["lon"])
for path in lists:
    for c in json.load(open(path))["caps"]:
        src[c["name"]] = (f"side/cap/cap_{c['name']}.png", True); where[c["name"]] = (c["lat"], c["lon"])
names = [n for n in src if os.path.exists(src[n][0]) and (not only or n in only.split(",") or n[0] == "c")]
idx = {n: k for k, n in enumerate(names)}
HD, RT = math.radians(225.3), math.radians(315.3); o = where["c00"]
def ground(n):               # metres right of and forward of c00's target
    e = (where[n][1] - o[1]) * 111320 * math.cos(math.radians(o[0])); nn = (where[n][0] - o[0]) * 110540
    return e * math.sin(RT) + nn * math.cos(RT), e * math.sin(HD) + nn * math.cos(HD)
FW, FD = 313.0, 421.0        # a frame's ground footprint, metres across and along


def photo(n):
    im = Image.open(src[n][0]).convert("L")
    return im.crop(CROP) if src[n][1] else im


sift = cv2.SIFT_create(nfeatures=12000)
cache = {}


def feats(n):
    if n not in cache:
        g = np.asarray(photo(n).resize((1568, 1516)))
        k, d = sift.detectAndCompute(g, None)
        cache[n] = (rectify.apply(H, np.array([p.pt for p in k]) * 2), d)
    return cache[n]


def offset(a, b):
    """Position of b's target relative to a's, in parallel px, and the number of inlier matches."""
    pa, da = feats(a); pb, db = feats(b)
    good = [m for m, n2 in cv2.BFMatcher().knnMatch(db, da, k=2) if m.distance < 0.75 * n2.distance]
    if len(good) < 12:
        return None
    src = pb[[g.queryIdx for g in good]]; dst = pa[[g.trainIdx for g in good]]
    M, inl = cv2.estimateAffinePartial2D(src, dst, method=cv2.RANSAC, ransacReprojThreshold=5)
    if M is None:
        return None
    inl = inl.ravel().astype(bool)
    s = float(np.hypot(M[0, 0], M[1, 0]))
    t = np.median(dst[inl] - src[inl], 0)
    return t, int(inl.sum()), s


fixed = {f["name"]: (f["x"], f["y"]) for f in json.load(open(fixed_path))["frames"]} if fixed_path else {}
pairs = []
for i, a in enumerate(names):
    for b in names[i + 1:]:
        if a in fixed and b in fixed: continue          # both already placed: nothing to measure
        (la, da), (lb, db) = ground(a), ground(b)
        if FW - abs(la - lb) > 25 and FD - abs(da - db) > 40: pairs.append((a, b))
rows, rhs, w, log = [], [], [], []
for a, b in pairs:
    r = offset(a, b)
    if r is None or r[1] < 15 or abs(r[2] - 1) > 0.02:
        log.append(f"{a}-{b}: rejected {None if r is None else (r[1], round(r[2], 4))}")
        continue
    t, n, s = r
    log.append(f"{a}-{b}: {t[0]:+.1f} {t[1]:+.1f} inliers {n} s {s:.4f}")
    rows.append((idx[a], idx[b])); rhs.append(t); w.append(min(n, 200) ** 0.5)
print("\n".join(log))
n = len(names)
def anchor(A, B):            # frames placed by --fixed stay where they are
    if not fixed: return A, B
    fa = np.zeros((len(fixed), n)); fb = np.zeros((len(fixed), 2)); k = 0
    for nm, xy in fixed.items():
        if nm in idx: fa[k, idx[nm]] = 1e4; fb[k] = np.asarray(xy) * 1e4; k += 1
    return np.vstack([A, fa[:k]]), np.vstack([B, fb[:k]])
keep = np.ones(len(rows), bool)
for it in range(4):
    A = np.zeros((int(keep.sum()) + 1, n)); B = np.zeros((int(keep.sum()) + 1, 2))
    for k, ((ia, ib), t, ww) in enumerate([x for x, kk in zip(zip(rows, rhs, w), keep) if kk]):
        A[k, ib] = ww; A[k, ia] = -ww; B[k] = np.asarray(t) * ww
    A[-1, idx["c00"]] = 100; B[-1] = 0
    A, B = anchor(A, B)
    P, *_ = np.linalg.lstsq(A, B, rcond=None)
    err = np.array([np.abs(P[ib] - P[ia] - np.asarray(t)).max() for (ia, ib), t in zip(rows, rhs)])
    newkeep = err < max(30, np.percentile(err, 90) * (1.5 if it < 2 else 1.0)) if it < 3 else err < 30
    print(f"iter {it}: kept {keep.sum()}, max err {err[keep].max():.1f}")
    if (newkeep == keep).all(): break
    keep = newkeep
print("dropped:", [f"{names[a]}-{names[b]} {err[k]:.0f}" for k, (a, b) in enumerate(rows) if not keep[k]])
rows = [r for r, kk in zip(rows, keep) if kk]; rhs = [r for r, kk in zip(rhs, keep) if kk]; w = [r for r, kk in zip(w, keep) if kk]
A = np.zeros((len(rows) + 1, n)); B = np.zeros((len(rows) + 1, 2))
for k, ((ia, ib), t, ww) in enumerate(zip(rows, rhs, w)):
    A[k, ib] = ww; A[k, ia] = -ww; B[k] = np.asarray(t) * ww
A[-1, idx["c00"]] = 100; B[-1] = 0
nrel = len(rows)
A, B = anchor(A, B)
P, *_ = np.linalg.lstsq(A, B, rcond=None)
res = A[:nrel] @ P - B[:nrel]
print("residuals px (weighted rms):", np.sqrt((res ** 2).mean(0)))
for k, ((ia, ib), t, ww) in enumerate(zip(rows, rhs, w)):
    e = P[ib] - P[ia] - np.asarray(t)
    if np.abs(e).max() > 8:
        print(f"  large: {names[ia]}-{names[ib]} {e.round(1)}")
missing = [names[k] for k in range(n) if not A[:nrel + 1, k].any() and names[k] not in fixed]
if missing:
    print("NOT PLACED:", missing)
json.dump({"frames": [{"name": nm, "x": float(P[k, 0]), "y": float(P[k, 1])} for k, nm in enumerate(names) if nm not in missing]}, open(OUT, "w"), indent=1)
