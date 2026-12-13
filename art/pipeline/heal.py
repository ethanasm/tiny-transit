"""Heal a stitched frame's seams with a second model pass.

1. Stitch the frame's tiles (tone matched, agree-most cuts) and remember which tile each pixel came from.
2. Redraw an 896 px window centred on every seam crossing (and where a seam meets the side edges),
   using the stitched art itself as the model's input, so the model sees both sides of each seam and
   draws them as one picture. One model process at a time, through gen.sh and its memory watchdog.
3. Match each redraw's broad colour to its input (only the broad tint, so a seam's colour step is not
   put back), then paste it in along a graph cut: the redraw must cover the old seams, the old art must
   keep the window's border, and in between the cut runs where old and new agree most.
usage: heal.py FRAME_DIR [--no-model] [--edges]"""
import os, subprocess, sys, time
import numpy as np
import maxflow
from PIL import Image
from scipy.ndimage import gaussian_filter, binary_dilation

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import tone
from stitch3 import load_frame, stitch_grid, T, SX, SY, N

ROOT = HERE   # gen.sh and the prompt live next to this script
CORE = 290        # px from the window centre within which old seams must be replaced
RING = 28         # px of the window border that must stay old art
SEAM_PAD = 24     # px around an old seam that counts as seam


def centres(W, H, edges=False):
    """Every interior seam crossing. With edges, also where the row seams meet the side edges
    (not needed once neighbouring frames overlap the sides and the joins are healed)."""
    xs = [SX * c + (T + SX) // 2 for c in range(N - 1)]
    ys = [SY * r + (T + SY) // 2 for r in range(N - 1)]
    out = [(x, y) for y in ys for x in xs]
    if edges:
        out += [(T // 2, y) for y in ys] + [(W - T // 2, y) for y in ys]
    return out


def model_running():
    return subprocess.run(["pgrep", "-f", "mflux-generate"], capture_output=True).returncode == 0


PAUSE = os.path.abspath("map/PAUSE")   # while this file exists, no new model run starts


START_FREE = 60   # % free memory needed before a run starts (a run takes ~20 points; gen.sh kills it below 35)


def free_pct():
    out = subprocess.run(["memory_pressure"], capture_output=True, text=True).stdout.strip().splitlines()[-1]
    return int("".join(ch for ch in out.split(":")[-1] if ch.isdigit()))


def draw(inp, out, prompt="p_corridor_empty.txt"):
    if os.path.exists(out):
        return
    for attempt in (1, 2):
        waited = 0
        while model_running() or os.path.exists(PAUSE) or free_pct() < START_FREE:
            if waited % 300 == 0 and waited and not model_running() and not os.path.exists(PAUSE):
                print(f"waiting for memory: {free_pct()}% free", flush=True)
            time.sleep(5); waited += 5
        p = subprocess.run([f"{ROOT}/gen.sh", out, f"{ROOT}/{prompt}", "896", "896", inp], capture_output=True, text=True)
        print(p.stdout.strip() or p.stderr.strip()[-200:], flush=True)
        if p.returncode == 0 and os.path.exists(out):
            return
        if attempt == 2:
            sys.exit("two model failures in a row, stopping")
        time.sleep(60)


def broad_match(new, ref, sigma=150.0):
    """Scale new so its broad colour (sigma px) matches ref where the two drew the same thing."""
    ds = 4
    small = lambda a: np.log(np.asarray(Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).resize((a.shape[1] // ds, a.shape[0] // ds), Image.BOX), np.float32) + 8)
    ln, lr = small(new), small(ref)
    dis = np.abs(gaussian_filter(ln - lr, (1.5, 1.5, 0))).sum(-1)
    m = np.exp(-(dis / 0.25) ** 2)[..., None].astype(np.float32)
    s = sigma / ds
    g = lambda a: gaussian_filter(a * m, (s, s, 0)) / np.maximum(gaussian_filter(m, (s, s, 0)), 1e-3)
    corr = np.clip(g(lr) - g(ln), -0.3, 0.3)
    full = np.stack([np.asarray(Image.fromarray(corr[..., c]).resize((new.shape[1], new.shape[0]), Image.BILINEAR)) for c in range(3)], -1)
    return np.clip((new + 8) * np.exp(full) - 8, 0, 255)


def paste(cur, new, seam, edges):
    """Graph cut between the current art (sink) and a redraw (source) inside one window.
    seam: bool mask of old seams to replace. edges: which window sides lie on the frame border
    (left, top, right, bottom); those sides need not stay old."""
    h, w = seam.shape
    d = np.abs(gaussian_filter(cur - new, (1, 1, 0))).sum(-1) + 3.0
    g = maxflow.Graph[float]()
    ids = g.add_grid_nodes((h, w))
    g.add_grid_edges(ids, weights=d, symmetric=True)
    yy, xx = np.mgrid[:h, :w]
    core = seam & (np.abs(xx - w / 2) < CORE) & (np.abs(yy - h / 2) < CORE)
    ring = np.zeros((h, w), bool)
    if not edges[0]: ring[:, :RING] = True
    if not edges[1]: ring[:RING, :] = True
    if not edges[2]: ring[:, -RING:] = True
    if not edges[3]: ring[-RING:, :] = True
    core &= ~ring
    big = 1e9
    g.add_grid_tedges(ids, np.where(core, big, 0), np.where(ring, big, 0))
    g.maxflow()
    take = ~g.get_grid_segments(ids)          # True on the source (redraw) side
    m = gaussian_filter(take.astype(np.float32), 1.0)[..., None]
    return cur * (1 - m) + new * m, take


def main():
    d = os.path.abspath(sys.argv[1])
    use_model = "--no-model" not in sys.argv
    hd = f"{d}/heal"; os.makedirs(hd, exist_ok=True)
    keys, arrs = load_frame(d)
    fixed = tone.match([(a, c * SX, r * SY) for a, (r, c) in zip(arrs, keys)])
    art, lab, cuts = stitch_grid(dict(zip(keys, fixed)))
    art = np.clip(art, 0, 255)
    Image.fromarray((art + 0.5).astype(np.uint8)).save(f"{d}/art3.png")
    H, W = lab.shape
    seam = np.zeros((H, W), bool)
    seam[:, 1:] |= lab[:, 1:] != lab[:, :-1]
    seam[1:, :] |= lab[1:, :] != lab[:-1, :]
    seam = binary_dilation(seam, iterations=SEAM_PAD)
    cur = art.copy()
    taken = np.zeros((H, W), bool)
    for i, (cx, cy) in enumerate(centres(W, H, "--edges" in sys.argv)):
        x0 = min(max(cx - T // 2, 0), W - T); y0 = min(max(cy - T // 2, 0), H - T)
        inp, out = f"{hd}/in_{i:02d}.png", f"{hd}/out_{i:02d}.png"
        if not os.path.exists(inp):
            Image.fromarray((art[y0:y0 + T, x0:x0 + T] + 0.5).astype(np.uint8)).save(inp)
        if use_model:
            draw(inp, out)
        if not os.path.exists(out):
            continue
        new = np.asarray(Image.open(out).convert("RGB").resize((T, T)), np.float32)
        new = broad_match(new, art[y0:y0 + T, x0:x0 + T])
        edges = (x0 == 0, y0 == 0, x0 + T == W, y0 + T == H)
        win, take = paste(cur[y0:y0 + T, x0:x0 + T], new, seam[y0:y0 + T, x0:x0 + T], edges)
        cur[y0:y0 + T, x0:x0 + T] = win
        taken[y0:y0 + T, x0:x0 + T] |= take
    Image.fromarray((np.clip(cur, 0, 255) + 0.5).astype(np.uint8)).save(f"{d}/art_healed.png")
    left = seam & ~taken
    print(f"{os.path.basename(d)}: cut disagreement {np.mean(cuts):.1f}, seam px left unhealed {left.mean() / max(seam.mean(), 1e-9):.1%}")


if __name__ == "__main__":
    main()
