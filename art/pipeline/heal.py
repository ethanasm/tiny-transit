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
import tempfile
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


def model_count():
    """Model runs going on this Mac (any session's, any folder). Each gen.sh run is a uvx wrapper that
    starts a python process a few seconds later, so count whichever of the two shows more."""
    def n(pat): return len(subprocess.run(["pgrep", "-f", pat], capture_output=True, text=True).stdout.split())
    return max(n("uvx --from mflux mflux-generate"), n("bin/python.*mflux-generate"))


def model_running():
    return model_count() > 0


MAX_RUNS = int(os.environ.get("MAX_MODEL_RUNS", 1))   # the pipeline's choice: two runs at once took this Mac to the 35% watchdog line
START_LOCK = os.path.join(tempfile.gettempdir(), "tt-mflux-start.lock")   # shared by every work folder on this Mac
PER_RUN = int(os.environ.get("PER_RUN", 20))  # % of memory one run takes at its peak (free went 70% -> 50%); two at once hit the 35% watchdog line
SETTLE = int(os.environ.get("SETTLE", 45))   # s a new run holds the start lock, so the next start sees its memory, not the free memory before it loaded


PAUSE = os.path.abspath("map/PAUSE")   # while this file exists, no new model run starts


START_FREE = int(os.environ.get("START_FREE", 60))   # % free before a run starts; one run takes about 20%, the watchdog kills at 35%


def free_pct():
    out = subprocess.run(["memory_pressure"], capture_output=True, text=True).stdout.strip().splitlines()[-1]
    return int("".join(ch for ch in out.split(":")[-1] if ch.isdigit()))


def draw(inp, out, prompt=None, seed=42):
    """One model draw of inp into out (kept if out exists), under the start lock, the run cap, the pause file
    and the memory checks. seed goes to gen.sh as SEED, set here so a SEED left in the shell never leaks in."""
    prompt = prompt or os.environ.get("DRAW_PROMPT", "p_corridor_empty.txt")   # the caller sets DRAW_PROMPT for the waterfront draw (README)
    if os.path.exists(out) and os.path.getsize(out) > 0:
        return
    for attempt in range(1, 7):     # a run the watchdog killed is retried after a pause
        # A killed run can leave an empty out behind; mflux then saves the retry as out_1.png and the empty file stays.
        if os.path.exists(out) and os.path.getsize(out) == 0: os.remove(out)
        waited = 0
        while True:
            if not os.path.exists(PAUSE) and model_count() < MAX_RUNS:
                try:
                    os.mkdir(START_LOCK); got = True
                except FileExistsError:
                    got = False
                    try:
                        if time.time() - os.path.getmtime(START_LOCK) > 300: os.rmdir(START_LOCK)   # left by a killed process
                    except OSError: pass
                if got:
                    k = model_count()     # each run takes about 20% of memory; a second needs room for both above the watchdog
                    if k < MAX_RUNS and free_pct() >= START_FREE + PER_RUN * k: break
                    os.rmdir(START_LOCK)
            if waited % 300 == 0 and waited and not os.path.exists(PAUSE):
                print(f"waiting: {model_count()} model runs, {free_pct()}% free", flush=True)
            time.sleep(5); waited += 5
        proc = subprocess.Popen([f"{ROOT}/gen.sh", out, f"{ROOT}/{prompt}", "896", "896", inp], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                env=dict(os.environ, SEED=str(seed)))
        try:
            proc.wait(timeout=SETTLE)
        except subprocess.TimeoutExpired:
            pass
        finally:
            try: os.rmdir(START_LOCK)
            except OSError: pass
        so, se = proc.communicate()
        print(so.strip() or se.strip()[-200:], flush=True)
        if proc.returncode == 0 and os.path.exists(out):
            return
        if attempt == 6:
            sys.exit("six model failures in a row, stopping")
        time.sleep(60 * attempt)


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


def paste(cur, new, seam, edges, keep=None):
    """Graph cut between the current art (sink) and a redraw (source) inside one window.
    seam: bool mask of old seams to replace. edges: which window sides lie on the frame border
    (left, top, right, bottom); those sides need not stay old. keep: bool mask of px that must stay
    old (compose.py's BASE_KEEP), held like the outer ring and never blended."""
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
    if keep is not None: ring |= keep
    core &= ~ring
    big = 1e9
    g.add_grid_tedges(ids, np.where(core, big, 0), np.where(ring, big, 0))
    g.maxflow()
    take = ~g.get_grid_segments(ids)          # True on the source (redraw) side
    m = gaussian_filter(take.astype(np.float32), 1.0)[..., None]
    if keep is not None: m[keep] = 0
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
    wmask = np.asarray(Image.open(f"{d}/water.png")) > 127 if os.path.exists(f"{d}/water.png") else None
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
            dry = wmask is not None and wmask[y0:y0 + T, x0:x0 + T].mean() < 0.02
            draw(inp, out, "p_corridor_empty.txt" if dry else None)   # the water prompt only where there is water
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
