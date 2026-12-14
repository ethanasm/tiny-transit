"""The two hand fixes on the waterfront-extension join (v2/ext_join/joined.png), after join_spot.py's model heal at map 11300,24020:
  ext_hand_fixes.py JOIN_DIR
1. X0 meets the arm (canvas window 3243,37593, 896 px): the red bus lane fades to grey across the join. The lane's axis and width
   are fitted to its clean red stretch, and the faded pixels inside that band (not trees, not already red) take the lane's red,
   scaled by their own brightness so shadows stay.
2. West of Pier 7 (canvas window 18408,40603, 1400 px): the X2 frame left a flat grey rectangle in open water. It is filled with
   a plane fitted to the water round it, up to 10 px short of the pier.
Both are colour edits, no model run. The model would not fix the lane: a join_spot.py heal there turned it brown, so that heal is not used (spots/unused_*)."""
import sys
import numpy as np, cv2
from PIL import Image
from scipy.ndimage import minimum_filter1d
Image.MAX_IMAGE_PIXELS = None


def lane(w):
    old = w.astype(np.float32); r, g, b = old[..., 0], old[..., 1], old[..., 2]
    pure = (r > g + 90) & (r > 150)
    n, lab, st, _ = cv2.connectedComponentsWithStats(pure.astype(np.uint8))
    i = np.argmax(st[1:, 4]) + 1; ys, xs = np.nonzero(lab == i)
    P = np.stack([xs, ys], 1).astype(np.float64); c = P.mean(0)
    ax, pe = np.linalg.svd(P - c, full_matrices=False)[2]
    if ax[0] < 0: ax = -ax
    lo, hi = np.percentile((P - c) @ pe, [2, 98])
    yy, xx = np.mgrid[:w.shape[0], :w.shape[1]]; Q = np.stack([xx, yy], -1) - c
    A, Pp = Q @ ax, Q @ pe
    band = (Pp > lo - 2) & (Pp < hi + 2) & (A < 265)   # stops short of the building the lane runs into
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    cand = band & ~pure & ~(g > r + 5)
    ref = np.median(old[(Pp > lo - 2) & (Pp < hi + 2) & pure], 0)
    k = np.clip(lum / np.median(lum[cand & (lum > 110)]), 0.35, 1.15)
    new = old.copy(); new[cand] = ref * k[cand, None]
    s = cv2.GaussianBlur(cand.astype(np.float32), (0, 0), 1.5)[..., None]
    return (old * (1 - s) + new * s).clip(0, 255).astype(np.uint8)


def water(w):
    wi = w.astype(np.int16); n2 = w.shape[0]
    sat = wi.max(2) - wi.min(2); mean = wi.mean(2)
    grey = cv2.morphologyEx(((sat < 14) & (mean > 120) & (mean < 200)).astype(np.uint8), cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(grey)
    # the pier: the tall grey part that reaches below the window's middle, right of the patch
    pier = max((i for i in range(1, n) if st[i, 3] > 500 and st[i, 0] > 800), key=lambda i: st[i, 4])
    left = np.full(n2, 10 ** 6); last = 10 ** 6
    for y in range(n2):
        xs = np.nonzero(lab[y] == pier)[0]
        if len(xs): last = xs[0]
        if 400 < y < 1200: left[y] = last
    env = minimum_filter1d(left, 61) - 10
    yy, xx = np.mgrid[:n2, :n2]; br = wi[..., 2] - wi[..., 0]
    m = (yy >= 500) & (yy <= 1090) & (xx >= 470) & (xx <= env[:, None]) & (br < 62)
    m = cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    m = cv2.dilate(m, np.ones((5, 5), np.uint8)).astype(bool) & (xx <= env[:, None]) & (yy >= 498)
    ring = cv2.dilate(m.astype(np.uint8), np.ones((121, 121), np.uint8)).astype(bool) & ~m
    wat = ring & (br > 70) & (sat > 60)
    A = np.stack([xx[wat], yy[wat], np.ones(wat.sum())], 1).astype(np.float64)
    fill = np.zeros(w.shape, np.float64)
    for ch in range(3):
        cf = np.linalg.lstsq(A, w[..., ch][wat].astype(np.float64), rcond=None)[0]
        fill[..., ch] = cf[0] * xx + cf[1] * yy + cf[2]
    s = cv2.GaussianBlur(m.astype(np.float32), (0, 0), 2.0)[..., None]
    return (w * (1 - s) + fill * s).clip(0, 255).astype(np.uint8)


def main():
    jd = sys.argv[1]
    j = np.asarray(Image.open(f"{jd}/joined.png").convert("RGB")).copy()
    ok = np.load(f"{jd}/valid.npy", mmap_mode="r")
    x0, y0 = 3243, 37593; win = j[y0:y0 + 896, x0:x0 + 896]
    j[y0:y0 + 896, x0:x0 + 896] = np.where(np.asarray(ok[y0:y0 + 896, x0:x0 + 896])[..., None], lane(win), win)
    x0, y0 = 18408, 40603; j[y0:y0 + 1400, x0:x0 + 1400] = water(j[y0:y0 + 1400, x0:x0 + 1400])
    Image.fromarray(j).save(f"{jd}/joined.png")


if __name__ == "__main__":
    main()
