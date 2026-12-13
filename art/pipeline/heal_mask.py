"""Redraw one window of a side frame with the model and cut the redraw in over a hand-edit mask, not the seams.
  heal_mask.py FRAME_DIR CX,CY POLY [POLY ...]      (frame px; POLY is x,y:x,y:x,y...)
heal_spots.py's variant for spots edited by hand (lane_trim.py, hand_fix.py): the model redraws the 896 px window
centred on CX,CY from the current art (as heal_spots does), then the redraw must cover the polygons (the edits and
their joins), the old art keeps the window border, and between the two the cut runs where old and new agree
(heal.paste's graph cut). Seams elsewhere in the window stay as they are, so the model's other changes in the
window (roof colours, parking marks) are not taken unless they sit on the cut's cheap path.
  SEED=n     model seed (default 42, gen.sh's); passed to gen.sh.
  MARGIN=n   the redraw is taken only within n px of the polygons (default 40); the cut runs in that band.
  DRAW_PROMPT=f  prompt file in the work folder (default p_corridor_empty.txt).
A waterfront frame (with water.png) is drawn on art_healed_model.png and its water painted again, as heal_spots.
Overwrites the art; keep a backup yourself. Redraws are cached in FRAME_DIR/hmask by centre, seed and prompt.
Writes FRAME_DIR/heal_mask_pair.png (before | after)."""
import os, subprocess, sys, time
import numpy as np, cv2
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import heal
from stitch3 import T

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = HERE   # gen.sh and the prompt live next to this script
WATER_TOOL = os.path.join(HERE, "water_frame.py")


def draw(inp, out, prompt, seed):
    """heal.draw with a seed: the same start lock, run cap, pause file and memory checks."""
    if seed == 42:
        return heal.draw(inp, out, prompt)
    if os.path.exists(out):
        return
    for attempt in range(1, 7):
        while True:
            if not os.path.exists(heal.PAUSE) and heal.model_count() < heal.MAX_RUNS:
                try:
                    os.mkdir(heal.START_LOCK); got = True
                except FileExistsError:
                    got = False
                    try:
                        if time.time() - os.path.getmtime(heal.START_LOCK) > 300: os.rmdir(heal.START_LOCK)
                    except OSError: pass
                if got:
                    k = heal.model_count()
                    if k < heal.MAX_RUNS and heal.free_pct() >= heal.START_FREE + heal.PER_RUN * k: break
                    os.rmdir(heal.START_LOCK)
            time.sleep(5)
        env = dict(os.environ, SEED=str(seed))
        proc = subprocess.Popen([f"{ROOT}/gen.sh", out, f"{ROOT}/{prompt}", "896", "896", inp], stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True, env=env)
        try:
            proc.wait(timeout=heal.SETTLE)
        except subprocess.TimeoutExpired:
            pass
        finally:
            try: os.rmdir(heal.START_LOCK)
            except OSError: pass
        so, se = proc.communicate()
        print(so.strip() or se.strip()[-200:], flush=True)
        if proc.returncode == 0 and os.path.exists(out):
            return
        if attempt == 6:
            sys.exit("six model failures in a row, stopping")
        time.sleep(60 * attempt)


def paste(cur, new, core, keep_old):
    """heal.paste's graph cut with explicit must-take (core) and must-keep (keep_old) masks."""
    import maxflow
    from scipy.ndimage import gaussian_filter
    h, w = core.shape
    d = np.abs(gaussian_filter(cur - new, (1, 1, 0))).sum(-1) + 3.0
    g = maxflow.Graph[float](); ids = g.add_grid_nodes((h, w)); g.add_grid_edges(ids, weights=d, symmetric=True)
    core = core & ~keep_old; big = 1e9
    g.add_grid_tedges(ids, np.where(core, big, 0), np.where(keep_old, big, 0)); g.maxflow()
    take = ~g.get_grid_segments(ids)
    m = gaussian_filter(take.astype(np.float32), 1.0)[..., None]
    return cur * (1 - m) + new * m, take


def main():
    d = os.path.abspath(sys.argv[1].rstrip("/")); cx, cy = map(int, sys.argv[2].split(","))
    polys = [np.array([[int(v) for v in p.split(",")] for p in s.split(":")], np.int32) for s in sys.argv[3:]]
    seed = int(os.environ.get("SEED", 42)); prompt = os.environ.get("DRAW_PROMPT", "p_corridor_empty.txt")
    water = os.path.exists(f"{d}/water.png")
    src = f"{d}/art_healed_model.png" if water else f"{d}/art_healed.png"
    before = np.asarray(Image.open(src).convert("RGB")).astype(np.float32); cur = before.copy()
    H, W = cur.shape[:2]
    x0 = min(max(cx - T // 2, 0), W - T); y0 = min(max(cy - T // 2, 0), H - T)
    m = np.zeros((H, W), np.uint8)
    for p in polys: cv2.fillPoly(m, [p], 1)
    sd = f"{d}/hmask"; os.makedirs(sd, exist_ok=True)
    tag = f"{cx}_{cy}" + (f"_s{seed}" if seed != 42 else "") + ("" if prompt == "p_corridor_empty.txt" else "_" + os.path.splitext(prompt)[0])
    inp, out = f"{sd}/in_{tag}.png", f"{sd}/out_{tag}.png"
    if not os.path.exists(out):
        Image.fromarray((cur[y0:y0 + T, x0:x0 + T] + 0.5).astype(np.uint8)).save(inp)
    draw(inp, out, prompt, seed)
    new = heal.broad_match(np.asarray(Image.open(out).convert("RGB").resize((T, T)), np.float32), cur[y0:y0 + T, x0:x0 + T])
    core = m[y0:y0 + T, x0:x0 + T].astype(bool)
    margin = int(os.environ.get("MARGIN", 40))
    band = cv2.dilate(core.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * margin + 1, 2 * margin + 1))).astype(bool)
    keep_old = ~band; R = heal.RING                     # outside the band, and the window's border, stay old art
    if x0 > 0: keep_old[:, :R] = True
    if y0 > 0: keep_old[:R, :] = True
    if x0 + T < W: keep_old[:, -R:] = True
    if y0 + T < H: keep_old[-R:, :] = True
    win, take = paste(cur[y0:y0 + T, x0:x0 + T], new, core, keep_old)
    cur[y0:y0 + T, x0:x0 + T] = win
    print(f"{os.path.basename(d)} heal_mask {cx},{cy} seed {seed}: redraw taken on {take.mean():.0%} of the window", flush=True)
    Image.fromarray((np.clip(cur, 0, 255) + 0.5).astype(np.uint8)).save(src)
    if water:
        subprocess.run([sys.executable, WATER_TOOL, "paint", src, f"{d}/water.png", f"{d}/art_healed.png", f"{d}/raw.png"], check=True)
    S = 640; px0 = min(max(cx - S // 2, 0), W - S); py0 = min(max(cy - S // 2, 0), H - S)
    pair = np.concatenate([before[py0:py0 + S, px0:px0 + S], np.full((S, 8, 3), 255, np.float32), cur[py0:py0 + S, px0:px0 + S]], 1)
    Image.fromarray(pair.astype(np.uint8)).save(f"{d}/heal_mask_pair.png")


if __name__ == "__main__":
    main()
