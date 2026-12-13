"""Heal chosen seam spots of a side frame with one more model pass each (heal.py's window, redraw and cut).
  heal_spots.py FRAME_DIR x,y [x,y ...]      (frame px)
For seams that are a tone step or band: the model redraws an 896 px window centred on the spot from the current
art, seeing both sides as one picture. A shape the seam cut in half is redrawn as it is (recut_spots.py is for
those). The redraw must cover the frame's old seams within heal.CORE of the centre; the old art keeps the window
border; the cut runs where the two agree, as in heal.py. Runs go through heal.draw: one model run at a time,
under gen.sh's watchdog. A waterfront frame (with water.png) is healed on art_healed_model.png and its water
painted again. Starts from the current art and overwrites it; the art before is kept as *_preheal.png, once.
Redraws are cached in FRAME_DIR/hspots by spot. Writes FRAME_DIR/heal_pairs.png (before | after per spot)."""
import os, shutil, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import binary_dilation
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import heal, tone
from stitch3 import load_frame, stitch_grid, T, SX, SY

WATER_TOOL = os.path.join(os.path.dirname(os.path.abspath(__file__)), "water_frame.py")


def main():
    d = os.path.abspath(sys.argv[1].rstrip("/")); spots = [tuple(map(int, s.split(","))) for s in sys.argv[2:]]
    if not spots: return
    water = os.path.exists(f"{d}/water.png")
    src = f"{d}/art_healed_model.png" if water else f"{d}/art_healed.png"
    keep = src.replace(".png", "_preheal.png")
    if not os.path.exists(keep): shutil.copy(src, keep)
    keys, arrs = load_frame(d)
    _, lab, _ = stitch_grid(dict(zip(keys, tone.match([(a, c * SX, r * SY) for a, (r, c) in zip(arrs, keys)]))))
    before = np.asarray(Image.open(src).convert("RGB")).astype(np.float32); cur = before.copy()
    H, W = cur.shape[:2]; lab = lab[:H, :W]
    seam = np.zeros((H, W), bool)
    seam[:, 1:] |= lab[:, 1:] != lab[:, :-1]; seam[1:, :] |= lab[1:, :] != lab[:-1, :]
    seam = binary_dilation(seam, iterations=heal.SEAM_PAD)
    wmask = np.asarray(Image.open(f"{d}/water.png")) > 127 if water else None
    sd = f"{d}/hspots"; os.makedirs(sd, exist_ok=True)
    for cx, cy in spots:
        x0 = min(max(cx - T // 2, 0), W - T); y0 = min(max(cy - T // 2, 0), H - T)
        inp, out = f"{sd}/in_{cx}_{cy}.png", f"{sd}/out_{cx}_{cy}.png"
        if not os.path.exists(out):
            Image.fromarray((cur[y0:y0 + T, x0:x0 + T] + 0.5).astype(np.uint8)).save(inp)
        wet = water and wmask[y0:y0 + T, x0:x0 + T].mean() >= 0.02
        heal.draw(inp, out, None if wet else "p_corridor_empty.txt")
        new = heal.broad_match(np.asarray(Image.open(out).convert("RGB").resize((T, T)), np.float32), cur[y0:y0 + T, x0:x0 + T])
        win, take = heal.paste(cur[y0:y0 + T, x0:x0 + T], new, seam[y0:y0 + T, x0:x0 + T], (x0 == 0, y0 == 0, x0 + T == W, y0 + T == H))
        cur[y0:y0 + T, x0:x0 + T] = win
        print(f"{os.path.basename(d)} heal {cx},{cy}: redraw taken on {take.mean():.0%} of the window", flush=True)
    Image.fromarray((np.clip(cur, 0, 255) + 0.5).astype(np.uint8)).save(src)
    if water:
        subprocess.run([sys.executable, WATER_TOOL, "paint", src, f"{d}/water.png", f"{d}/art_healed.png", f"{d}/raw.png"], check=True)
    S = 420; n = len(spots)
    sheet = Image.new("RGB", (2 * (2 * S + 10), ((n + 1) // 2) * (S + 22)), "white"); dr = ImageDraw.Draw(sheet)
    for i, (cx, cy) in enumerate(spots):
        x0 = min(max(cx - S // 2, 0), W - S); y0 = min(max(cy - S // 2, 0), H - S)
        X, Y = (i % 2) * (2 * S + 10), (i // 2) * (S + 22)
        for k, a in enumerate((before, cur)):
            sheet.paste(Image.fromarray(a[y0:y0 + S, x0:x0 + S].astype(np.uint8)), (X + k * S, Y + 20))
        dr.text((X + 2, Y + 3), f"{os.path.basename(d)} {cx},{cy}  before | after", fill="black")
    sheet.save(f"{d}/heal_pairs.png")


if __name__ == "__main__":
    main()
