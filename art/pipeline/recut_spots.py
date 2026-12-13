"""Re-cut a side frame's stitch at chosen seam spots, so a seam that breaks a shape moves to where tiles agree.
  recut_spots.py FRAME_DIR x,y [x,y ...]      (frame px; seam_score.py lists the worst spots)
A model pass redraws what its input shows, a shape cut in half by a seam included, so it cannot mend these.
Instead, for each spot this takes one tone-matched source tile that covers the spot with R px to spare, and
graph-cuts it into the current art: within R of the spot it must be that tile, the tile's 28 px border must stay
the current art (except on the frame's own border), and the cut runs where the two agree most. Of the tiles that cover the spot, the cheapest cut
wins (RECUT_MAX_STEP can refuse one whose new seam steps more than it; the step does not tell a good
re-cut from a bad one, so judge the pairs by eye and pass only the spots worth keeping). A waterfront frame (one with water.png) is cut on art_healed_model.png and its water painted again, as
run_side.py does. The art before the first pass is kept as *_prespots.png, and each run starts from it, so the
result depends only on the spots given. Writes FRAME_DIR/recut_pairs.png (before | after at each spot)."""
import os, shutil, subprocess, sys
import numpy as np, maxflow
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter, binary_erosion
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tone
from stitch3 import load_frame, T, SX, SY

R = int(os.environ.get("RECUT_R", "170"))
MAX_STEP = float(os.environ.get("RECUT_MAX_STEP", "inf"))   # a re-cut whose new seam steps more than this is not kept; off by default (it does not tell good from bad)
RING = 28
WATER_TOOL = os.path.join(os.path.dirname(os.path.abspath(__file__)), "water_frame.py")


def cut(win, tile, core, edges):
    h, w = core.shape
    g = maxflow.Graph[float](); ids = g.add_grid_nodes((h, w))
    g.add_grid_edges(ids, weights=np.abs(gaussian_filter(win - tile, (1, 1, 0))).sum(-1) + 3.0, symmetric=True)
    ring = np.zeros((h, w), bool)        # sides on the frame's own border need not stay the current art
    if not edges[0]: ring[:, :RING] = True
    if not edges[1]: ring[:RING, :] = True
    if not edges[2]: ring[:, -RING:] = True
    if not edges[3]: ring[-RING:, :] = True
    g.add_grid_tedges(ids, np.where(core & ~ring, 1e9, 0), np.where(ring, 1e9, 0))
    cost = g.maxflow(); take = ~g.get_grid_segments(ids)
    return cost, take


def main():
    d = os.path.abspath(sys.argv[1].rstrip("/")); spots = [tuple(map(int, s.split(","))) for s in sys.argv[2:]]
    water = os.path.exists(f"{d}/water.png")
    src = f"{d}/art_healed_model.png" if water else f"{d}/art_healed.png"
    pre = src.replace(".png", "_prespots.png")
    if not os.path.exists(pre): shutil.copy(src, pre)
    keys, arrs = load_frame(d)
    tiles = dict(zip(keys, tone.match([(a, c * SX, r * SY) for a, (r, c) in zip(arrs, keys)])))
    before = np.asarray(Image.open(pre).convert("RGB")).astype(np.float32); cur = before.copy()
    H, W = cur.shape[:2]
    for cx, cy in spots:
        best = None
        for (r, c), t in tiles.items():
            x0, y0 = c * SX, r * SY
            t = np.asarray(t, np.float32)[:min(T, H - y0), :min(T, W - x0)]; h, w = t.shape[:2]
            edges = (x0 == 0, y0 == 0, x0 + w >= W, y0 + h >= H)
            if not ((edges[0] or x0 + R <= cx) and (edges[2] or cx <= x0 + w - R) and x0 <= cx < x0 + w
                    and (edges[1] or y0 + R <= cy) and (edges[3] or cy <= y0 + h - R) and y0 <= cy < y0 + h): continue
            yy, xx = np.mgrid[:h, :w]
            cost, take = cut(cur[y0:y0 + h, x0:x0 + w], t, (xx + x0 - cx) ** 2 + (yy + y0 - cy) ** 2 < R * R, edges)
            if best is None or cost < best[0]: best = (cost, (r, c), x0, y0, t, take)
        if best is None:
            print(f"{os.path.basename(d)} spot {cx},{cy}: no tile covers it with {R} px to spare inside the frame"); continue
        cost, rc, x0, y0, t, take = best; h, w = t.shape[:2]
        # the new seam: where take's edge runs inside the frame; its step is the mean colour gap across it
        edge = take ^ binary_erosion(take, iterations=2)
        edge[:, :2] &= x0 > 0; edge[:2, :] &= y0 > 0; edge[:, -2:] &= x0 + w < W; edge[-2:, :] &= y0 + h < H
        step = float(np.abs(cur[y0:y0 + h, x0:x0 + w] - t)[edge].mean()) if edge.any() else 0.0
        if step > MAX_STEP:
            print(f"{os.path.basename(d)} spot {cx},{cy}: tile {rc} kept out, its new seam steps {step:.0f}", flush=True); continue
        m = gaussian_filter(take.astype(np.float32), 1.0)[..., None]
        cur[y0:y0 + h, x0:x0 + w] = cur[y0:y0 + h, x0:x0 + w] * (1 - m) + t * m
        print(f"{os.path.basename(d)} spot {cx},{cy}: tile {rc}, new seam steps {step:.0f}, {take.sum()} px", flush=True)
    Image.fromarray((np.clip(cur, 0, 255) + 0.5).astype(np.uint8)).save(src)
    if water:
        subprocess.run([sys.executable, WATER_TOOL, "paint", src, f"{d}/water.png", f"{d}/art_healed.png", f"{d}/raw.png"], check=True)
    n = len(spots); S = 420
    if not n: return              # no spots: the art is the pre-spot art; no pairs sheet to draw
    sheet = Image.new("RGB", (2 * (2 * S + 10), ((n + 1) // 2) * (S + 22)), "white"); dr = ImageDraw.Draw(sheet)
    for i, (cx, cy) in enumerate(spots):
        x0 = min(max(cx - S // 2, 0), W - S); y0 = min(max(cy - S // 2, 0), H - S)
        X, Y = (i % 2) * (2 * S + 10), (i // 2) * (S + 22)
        for k, a in enumerate((before, cur)):
            sheet.paste(Image.fromarray(a[y0:y0 + S, x0:x0 + S].astype(np.uint8)), (X + k * S, Y + 20))
        dr.text((X + 2, Y + 3), f"{os.path.basename(d)} {cx},{cy}  before | after", fill="black")
    sheet.save(f"{d}/recut_pairs.png")


if __name__ == "__main__":
    main()
