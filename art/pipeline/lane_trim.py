"""Mend a red lane a seam cut off on a diagonal, by hand-chosen spot.
  lane_trim.py IN.png OUT.png OP x,y [LEN] [OP x,y [LEN] ...]
OP is square, carry or erase; x,y (image px) is on the cut. Near the spot this finds the red lane, its direction (from
the red px within FIT px) and where its full width stops (the start of the diagonal wedge).
  square        ends the lane square there: the wedge is filled from the strip just beyond it, shifted along
                the lane, so whatever the street has past the lane's end (kerb, bike strip, road) runs on.
  carry LEN     carries the lane LEN px on past the wedge: each px across the lane takes the colour of the lane's
                last full-width cross-section at the same offset, so its edges and shading run straight on.
  erase         removes the red piece at the spot (a stub, a fragment, paint on a facade), filled from around it.
Prints the lane's width and the px changed; refuses a spot with no red lane within FIT px."""
import sys
import numpy as np, cv2
from PIL import Image

FIT = 160


def red(a):
    a = a.astype(int); return (a[..., 0] > a[..., 1] + 70) & (a[..., 0] > a[..., 2] + 60)


def lane_at(a, x, y):
    H, W = a.shape[:2]
    x0, y0, x1, y1 = max(x - FIT, 0), max(y - FIT, 0), min(x + FIT, W), min(y + FIT, H)
    m = red(a[y0:y1, x0:x1]).astype(np.uint8)
    n, lab, st, _ = cv2.connectedComponentsWithStats(m, connectivity=8)
    lab[(st[:, 4] < 10)[lab] & (lab > 0)] = 0   # a speck of a few red px is no lane (and cannot be fitted)
    if not lab.any(): return None
    yy, xx = np.nonzero(lab)
    k = lab[yy, xx][np.argmin((xx + x0 - x) ** 2 + (yy + y0 - y) ** 2)]
    py, px = np.nonzero(lab == k); P = np.stack([px + x0, py + y0], 1).astype(float)
    c = P.mean(0); _, _, vt = np.linalg.svd(P - c, full_matrices=False); u, nrm = vt[0], vt[1]
    t, s = (P - c) @ u, (P - c) @ nrm
    # the cut end is the end of the red nearer the spot
    ts = (np.array([x, y]) - c) @ u
    d = 1 if abs(t.max() - ts) < abs(t.min() - ts) else -1
    tb = np.round(t * d).astype(int); lo = tb.min()
    width = np.bincount(tb - lo, minlength=tb.max() - lo + 1)
    full = np.median(width[: max(len(width) // 2, 1)])
    ok = np.flatnonzero(width >= 0.9 * full)
    t_sq = ok.max() + lo; t_end = tb.max()
    sec = s[(tb >= t_sq - 3) & (tb <= t_sq)]
    return dict(c=c, u=u * d, n=nrm, t_sq=t_sq, t_end=t_end, smin=np.percentile(sec, 1) - 1, smax=np.percentile(sec, 99) + 1,
                width=full, mask=lab == k, box=(x0, y0, x1, y1))


def coords(a, L, margin):
    H, W = a.shape[:2]; yy, xx = np.mgrid[:H, :W]
    t = (xx - L["c"][0]) * L["u"][0] + (yy - L["c"][1]) * L["u"][1]
    s = (xx - L["c"][0]) * L["n"][0] + (yy - L["c"][1]) * L["n"][1]
    return xx, yy, t, s


def main():
    a = np.array(Image.open(sys.argv[1]).convert("RGB")); out = sys.argv[2]; args = sys.argv[3:]; i = 0
    while i < len(args):
        op = args[i]; x, y = map(int, args[i + 1].split(",")); i += 2
        n = int(args[i]) if op == "carry" else 0; i += op == "carry"
        L = lane_at(a, x, y)
        if L is None: sys.exit(f"{op} {x},{y}: no red lane within {FIT} px")
        x0, y0, x1, y1 = (max(x - 2 * FIT, 0), max(y - 2 * FIT, 0), min(x + 2 * FIT, a.shape[1]), min(y + 2 * FIT, a.shape[0]))
        sub = a[y0:y1, x0:x1]; Ls = dict(L, c=L["c"] - [x0, y0])
        xx, yy, t, s = coords(sub, Ls, 0)
        inlane = (s >= L["smin"]) & (s <= L["smax"])
        if op == "square":
            # only this lane's own red (its component, grown a little): other red lanes on the line's
            # extension, such as a lane across the street, are left alone
            own = np.zeros(a.shape[:2], np.uint8); bx0, by0, bx1, by1 = L["box"]; own[by0:by1, bx0:bx1] = L["mask"]
            own = cv2.dilate(own[y0:y1, x0:x1], np.ones((7, 7), np.uint8)).astype(bool)
            wedge = red(sub) & (t > L["t_sq"]) & (np.abs(s) <= L["width"] * 2 + 8) & own
            wedge = cv2.dilate(wedge.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool) & (t > L["t_sq"])
            shift = L["t_end"] - L["t_sq"] + 6
            sx = np.clip(np.round(xx + shift * L["u"][0]).astype(int), 0, sub.shape[1] - 1)
            sy = np.clip(np.round(yy + shift * L["u"][1]).astype(int), 0, sub.shape[0] - 1)
            src = sub[sy, sx].copy(); bad = red(src)
            new = sub.copy(); new[wedge] = src[wedge]
            if (wedge & bad).any(): new = cv2.inpaint(new, (wedge & bad).astype(np.uint8), 5, cv2.INPAINT_TELEA)
            changed = wedge
        elif op == "erase":
            m = np.zeros(a.shape[:2], bool); bx0, by0, bx1, by1 = L["box"]; m[by0:by1, bx0:bx1] = L["mask"]
            m = cv2.dilate(m[y0:y1, x0:x1].astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
            new = cv2.inpaint(sub.copy(), m.astype(np.uint8), 7, cv2.INPAINT_TELEA)
            changed = m
        else:
            span = inlane & (t > L["t_sq"]) & (t <= L["t_end"] + n)
            k = np.round(s[span] - L["smin"]).astype(int)
            prof_mask = inlane & (t > L["t_sq"] - 4) & (t <= L["t_sq"])
            ks = np.round(s[prof_mask] - L["smin"]).astype(int); vals = sub[prof_mask].astype(float)
            nb = int(np.ceil(L["smax"] - L["smin"])) + 2
            prof = np.zeros((nb, 3)); cnt = np.zeros(nb)
            np.add.at(prof, ks, vals); np.add.at(cnt, ks, 1)
            have = cnt > 0; prof[have] /= cnt[have][:, None]
            idx = np.arange(nb); prof = np.stack([np.interp(idx, idx[have], prof[have, c]) for c in range(3)], 1)
            new = sub.copy(); new[span] = prof[np.clip(k, 0, nb - 1)].astype(np.uint8)
            changed = span
        # soften only the outer px of the change
        w = cv2.GaussianBlur(changed.astype(np.float32), (0, 0), 0.8)[..., None]
        a[y0:y1, x0:x1] = (new * w + sub * (1 - w)).astype(np.uint8)
        print(f"{op} {x},{y}: lane {L['width']:.0f} px wide, {int(changed.sum())} px changed")
    Image.fromarray(a).save(out)


if __name__ == "__main__":
    main()
