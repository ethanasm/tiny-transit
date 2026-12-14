"""Model spot-heal on a finished join: redraw the 896 px window round a spot and cut it in over a disk there.
  join_spot.py JOIN_DIR MAP_DIR MX,MY [R]      (spot in MAP_DIR's map px; R: disk radius in canvas px, default 160)
Finds the spot on the join canvas by matching a map crop (final.py scaled the canvas by F = 0.6 after a crop and
moved ground for its height, so the place is searched for), draws the window with heal.draw (one model run at a
time, cached in JOIN_DIR/spots/ by spot and redrawn when the window under it has changed), colour-matches it and pastes it along heal.paste's graph cut: the disk must take
the redraw, the window's outer ring stays old. Writes JOIN_DIR/joined.png in place; the first run keeps
JOIN_DIR/joined_before_spots.png."""
import json, os, shutil, sys
import numpy as np, cv2
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import heal
Image.MAX_IMAGE_PIXELS = None
F = 0.6; T = 896


def map_crop(md, x0, y0, x1, y1):
    m = json.load(open(f"{md}/manifest.json")); ts = m["tileSize"]; lv = m["levels"][0]
    out = np.zeros((y1 - y0, x1 - x0, 3), np.uint8)
    for r in range(y0 // ts, (y1 - 1) // ts + 1):
        for c in range(x0 // ts, (x1 - 1) // ts + 1):
            p = f"{md}/" + lv["path"].replace("map/", "").format(col=c, row=r)
            if not os.path.exists(p): continue
            t = np.asarray(Image.open(p).convert("RGB")); ty, tx = r * ts, c * ts
            ys, ye = max(y0, ty), min(y1, ty + t.shape[0]); xs, xe = max(x0, tx), min(x1, tx + t.shape[1])
            out[ys - y0:ye - y0, xs - x0:xe - x0] = t[ys - ty:ye - ty, xs - tx:xe - tx]
    return out


def main():
    jd, md = sys.argv[1], sys.argv[2]; mx, my = map(int, sys.argv[3].split(",")); R = int(sys.argv[4]) if len(sys.argv) > 4 else 160
    sd = f"{jd}/spots"; os.makedirs(sd, exist_ok=True)
    if not os.path.exists(f"{jd}/joined_before_spots.png"): shutil.copy(f"{jd}/joined.png", f"{jd}/joined_before_spots.png")
    art = np.asarray(Image.open(f"{jd}/joined.png").convert("RGB")).copy(); H, W = art.shape[:2]
    # where final.py's crop put the art: the first and last canvas rows and columns with art
    ok = np.load(f"{jd}/valid.npy", mmap_mode="r")
    cols = np.nonzero(ok.any(0))[0]; rows = np.nonzero(ok.any(1))[0]
    gx, gy = int(cols[0] + mx / F), int(rows[0] + my / F)
    # search: a 300 px map crop at F against the canvas around the guess
    q = map_crop(md, mx - 150, my - 150, mx + 150, my + 150)
    qs = cv2.resize(q, (int(300 / F), int(300 / F)), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    S = 1100
    sx0, sy0 = max(gx - S, 0), max(gy - S, 0)
    reg = art[sy0:min(gy + S, H), sx0:min(gx + S, W)].astype(np.float32)
    res = cv2.matchTemplate(reg, qs, cv2.TM_CCOEFF_NORMED); _, best, _, loc = cv2.minMaxLoc(res)
    cx, cy = sx0 + loc[0] + qs.shape[1] // 2, sy0 + loc[1] + qs.shape[0] // 2
    print(f"spot {mx},{my}: canvas {cx},{cy} (match {best:.2f}, guess off by {cx - gx},{cy - gy})", flush=True)
    if best < 0.8: sys.exit("no confident match; not touching the join")
    x0 = min(max(cx - T // 2, 0), W - T); y0 = min(max(cy - T // 2, 0), H - T)
    inp, out = f"{sd}/in_{mx}_{my}.png", f"{sd}/out_{mx}_{my}.png"
    win = art[y0:y0 + T, x0:x0 + T]
    if os.path.exists(inp) and not np.array_equal(np.asarray(Image.open(inp).convert("RGB")), win):
        os.remove(inp)                                  # the join changed under this spot: the cached redraw is stale
        if os.path.exists(out): os.remove(out)
    if not os.path.exists(inp): Image.fromarray(win).save(inp)
    del art, reg; import gc; gc.collect()     # the join is GBs: let it go while the model runs (heal.draw waits for free memory)
    heal.draw(os.path.abspath(inp), os.path.abspath(out))
    art = np.asarray(Image.open(f"{jd}/joined.png").convert("RGB")).copy()
    old = art[y0:y0 + T, x0:x0 + T].astype(np.float32)
    new = heal.broad_match(np.asarray(Image.open(out).convert("RGB").resize((T, T)), np.float32), old)
    yy, xx = np.mgrid[:T, :T]
    disk = (xx - (cx - x0)) ** 2 + (yy - (cy - y0)) ** 2 < R * R
    okw = np.asarray(ok[y0:y0 + T, x0:x0 + T])
    win, take = heal.paste(old, new, disk & okw, (False,) * 4)
    art[y0:y0 + T, x0:x0 + T] = np.where(okw[..., None], np.clip(win + 0.5, 0, 255), old).astype(np.uint8)
    Image.fromarray(art).save(f"{jd}/joined.png")
    pair = np.concatenate([old.astype(np.uint8), art[y0:y0 + T, x0:x0 + T]], 1)
    Image.fromarray(pair).save(f"{sd}/pair_{mx}_{my}.png")
    print(f"spot {mx},{my}: redraw taken on {take.mean() * 100:.0f}% of the window", flush=True)


if __name__ == "__main__":
    main()
