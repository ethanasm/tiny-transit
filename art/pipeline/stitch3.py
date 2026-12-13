"""Stitch one frame's drawn tiles: smooth tone matching (tone.py), then cut each overlap along the
path where the two drawings agree most, with a 1 px feather so nothing ghosts.
usage: stitch3.py FRAME_DIR OUT [--seams SEAMS_DEBUG.png]"""
import sys
import numpy as np
from PIL import Image
from scipy.ndimage import uniform_filter, gaussian_filter, sobel

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import tone

T, SX, SY, N = 896, 560, 534, 5


def seam_path(a, b, margin=10):
    """Top-to-bottom cut through an overlap where a (left) and b (right) agree most.
    Cost: colour difference, plus a penalty for crossing detail that only one side has."""
    d = np.abs(a - b).sum(-1)
    ga = np.hypot(sobel(a.mean(-1), 0), sobel(a.mean(-1), 1))
    gb = np.hypot(sobel(b.mean(-1), 0), sobel(b.mean(-1), 1))
    cost = uniform_filter(d, 5) + 0.15 * uniform_filter(np.abs(ga - gb), 5) + 2.0
    H, W = cost.shape
    cost[:, :margin] += 1e4; cost[:, -margin:] += 1e4
    acc = cost.copy()
    back = np.zeros((H, W), np.int8)
    for y in range(1, H):
        p = acc[y - 1]
        cand = np.stack([np.r_[np.inf, p[:-1]], p, np.r_[p[1:], np.inf]])
        k = cand.argmin(0)
        acc[y] += cand[k, np.arange(W)]
        back[y] = k - 1
    x = int(acc[-1].argmin())
    path = np.empty(H, int)
    for y in range(H - 1, -1, -1):
        path[y] = x
        x += int(back[y, x])
    return path, float(d[np.arange(H), path].mean() / 3)


def join_lr(a, b, O, la=None, lb=None):
    """a on the left, b on the right, overlapping by O columns. la, lb: optional label images
    (which tile each pixel came from), joined along the same cut."""
    oa, ob = a[:, -O:], b[:, :O]
    path, cut = seam_path(oa, ob)
    xs = np.arange(O)[None, :]
    left = xs < path[:, None]
    m = gaussian_filter(left.astype(np.float32), 1.0)[..., None]
    mid = oa * m + ob * (1 - m)
    out = np.concatenate([a[:, :-O], mid, b[:, O:]], 1)
    if la is None:
        return out, cut
    lmid = np.where(left, la[:, -O:], lb[:, :O])
    return out, cut, np.concatenate([la[:, :-O], lmid, lb[:, O:]], 1)


def stitch_grid(tiles):
    """tiles: dict (r, c) -> array, already tone matched.
    Returns the frame, a label image (r * N + c of the tile each pixel came from) and the cut disagreements."""
    rows, labs, cuts = [], [], []
    for r in range(N):
        row = tiles[(r, 0)]; lab = np.full((T, T), r * N, np.int16)
        for c in range(1, N):
            row, k, lab = join_lr(row, tiles[(r, c)], T - SX, lab, np.full((T, T), r * N + c, np.int16)); cuts.append(k)
        rows.append(row); labs.append(lab)
    full, lab = rows[0], labs[0]
    for r in range(1, N):
        j, k, l = join_lr(full.transpose(1, 0, 2), rows[r].transpose(1, 0, 2), T - SY, lab.T, labs[r].T)
        full = j.transpose(1, 0, 2); lab = l.T; cuts.append(k)
    return full, lab, cuts


def load_frame(d):
    keys = [(r, c) for r in range(N) for c in range(N)]
    arrs = [np.asarray(Image.open(f"{d}/tile_{r}{c}.png").convert("RGB").resize((T, T)), np.float32) for r, c in keys]
    return keys, arrs


def main():
    d, outp = sys.argv[1], sys.argv[2]
    keys, arrs = load_frame(d)
    fixed = tone.match([(a, c * SX, r * SY) for a, (r, c) in zip(arrs, keys)])
    full, _, cuts = stitch_grid(dict(zip(keys, fixed)))
    Image.fromarray(np.clip(full + 0.5, 0, 255).astype(np.uint8)).save(outp)
    print(f"cut disagreement mean {np.mean(cuts):.1f} max {np.max(cuts):.1f} | {full.shape[1]}x{full.shape[0]}")


if __name__ == "__main__":
    main()
