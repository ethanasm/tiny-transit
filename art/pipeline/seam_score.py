"""Score the seams heal.py left unhealed in a side frame, so the visible ones can be found and healed.
  seam_score.py FRAME_DIR [N]   -> prints the worst N 64 px seam blocks (frame px) and writes FRAME_DIR/seams_worst.png
A seam is where the stitched tiles meet (stitch3's labels). At each unhealed seam px the score is the colour step
across the seam (4 px either side) minus the mean step just beside it, so an edge the art really has (a kerb, a
wall) scores low and a break the cut made scores high. Blocks with fewer than 20 seam px are skipped."""
import os, sys
import numpy as np
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tone
from stitch3 import load_frame, stitch_grid, SX, SY

B = 64


def score_frame(d):
    keys, arrs = load_frame(d)
    fixed = tone.match([(a, c * SX, r * SY) for a, (r, c) in zip(arrs, keys)])
    _, lab, _ = stitch_grid(dict(zip(keys, fixed)))
    h = np.asarray(Image.open(f"{d}/art_healed.png").convert("RGB")).astype(np.float32)
    a3 = np.asarray(Image.open(f"{d}/art3.png").convert("RGB")).astype(np.float32)
    H, W = h.shape[:2]; lab = lab[:H, :W]
    score = np.zeros((H, W), np.float32)
    for axis in (1, 0):
        s = np.zeros((H, W), bool)
        if axis: s[:, 1:] = lab[:, 1:] != lab[:, :-1]
        else: s[1:, :] = lab[1:, :] != lab[:-1, :]
        ys, xs = np.nonzero(s)
        ok = (xs >= 9) & (xs < W - 9) & (ys >= 9) & (ys < H - 9); ys, xs = ys[ok], xs[ok]
        dy, dx = (0, 1) if axis else (1, 0)
        p = lambda k: h[ys + k * dy, xs + k * dx]
        v = np.abs(p(3) - p(-4)).mean(1) - 0.5 * (np.abs(p(7) - p(3)).mean(1) + np.abs(p(-4) - p(-8)).mean(1))
        score[ys, xs] = np.maximum(score[ys, xs], v)
    score[np.abs(h - a3).max(2) > 6] = 0          # healed px
    bs = score[:H // B * B, :W // B * B].reshape(H // B, B, W // B, B)
    cnt = (bs > 0).sum((1, 3))
    m = np.where(cnt > 20, np.clip(bs, 0, None).sum((1, 3)) / np.maximum(cnt, 1), 0)
    return h, m


def main():
    d = sys.argv[1].rstrip("/"); n = int(sys.argv[2]) if len(sys.argv) > 2 else 8
    h, m = score_frame(d); H, W = h.shape[:2]
    order = np.dstack(np.unravel_index(np.argsort(-m, axis=None), m.shape))[0][:n]
    sheet = Image.new("RGB", (4 * 266, ((n + 3) // 4) * 290), "white"); dr = ImageDraw.Draw(sheet)
    name = os.path.basename(d)
    for i, (r, c) in enumerate(order):
        cy, cx = r * B + B // 2, c * B + B // 2
        x0 = min(max(cx - 128, 0), W - 256); y0 = min(max(cy - 128, 0), H - 256)
        X, Y = (i % 4) * 266, (i // 4) * 290
        sheet.paste(Image.fromarray(h[y0:y0 + 256, x0:x0 + 256].astype(np.uint8)), (X, Y + 20))
        dr.text((X + 2, Y + 3), f"{name} {cx},{cy} s={m[r, c]:.0f}", fill="black")
        print(name, cx, cy, round(float(m[r, c]), 1))
    sheet.save(f"{d}/seams_worst.png")


if __name__ == "__main__":
    main()
