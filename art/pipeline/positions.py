"""Place every frame (spine c00-c14, side L00-L14 and R00-R14) on one parallel-projection canvas.

Pairwise offsets between overlapping frames come from SIFT matches on the Google Earth photos, mapped
through the rectifying homography (so a pair differs by a pure translation); a least-squares solve over
all pairs gives each frame's target position, with c00's target at (0, 0).
Writes map/layout.json."""
import json, os, sys, numpy as np, cv2
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import rectify

CROP = (0, 98, 3136, 3130)
H = rectify.H_frame_to_par()
names = [f"c{i:02d}" for i in range(15)] + [f"L{i:02d}" for i in range(15)] + [f"R{i:02d}" for i in range(15)]
idx = {n: k for k, n in enumerate(names)}


def photo(n):
    if n[0] == "c":
        return Image.open(f"spine/c{n[1:]}/raw.png").convert("L")
    return Image.open(f"side/cap/cap_{n}.png").convert("L").crop(CROP)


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


pairs = []
for i in range(15):
    for col in "cLR":
        if i < 14:
            pairs.append((f"{col}{i:02d}", f"{col}{i + 1:02d}"))
    for side in "LR":
        pairs.append((f"c{i:02d}", f"{side}{i:02d}"))
        if i < 14:
            pairs.append((f"c{i:02d}", f"{side}{i + 1:02d}"))
            pairs.append((f"c{i + 1:02d}", f"{side}{i:02d}"))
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
keep = np.ones(len(rows), bool)
for it in range(4):
    A = np.zeros((int(keep.sum()) + 1, n)); B = np.zeros((int(keep.sum()) + 1, 2))
    for k, ((ia, ib), t, ww) in enumerate([x for x, kk in zip(zip(rows, rhs, w), keep) if kk]):
        A[k, ib] = ww; A[k, ia] = -ww; B[k] = np.asarray(t) * ww
    A[-1, idx["c00"]] = 100; B[-1] = 0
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
P, *_ = np.linalg.lstsq(A, B, rcond=None)
res = A[:-1] @ P - B[:-1]
print("residuals px (weighted rms):", np.sqrt((res ** 2).mean(0)))
for k, ((ia, ib), t, ww) in enumerate(zip(rows, rhs, w)):
    e = P[ib] - P[ia] - np.asarray(t)
    if np.abs(e).max() > 8:
        print(f"  large: {names[ia]}-{names[ib]} {e.round(1)}")
missing = [names[k] for k in range(n) if not A[:, k].any()]
if missing:
    print("NOT PLACED:", missing)
json.dump({"frames": [{"name": nm, "x": float(P[k, 0]), "y": float(P[k, 1])} for k, nm in enumerate(names) if nm not in missing]}, open("map/layout.json", "w"), indent=1)
