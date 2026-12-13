"""Redraw a bad patch of the joined art from the photo join, for a spot where the model drew a tile wrong
(too flat, invented buildings). Windows of the photo join (same canvas, so the same geometry) are drawn by
the model, colour matched to the art around them, and pasted one after another along graph cuts like
heal.py's: inside the bad rectangle the redraw must win, the window's outer ring must stay as it is.
  redraw_region.py JOIN_DIR PHOTO_JOIN_DIR MAP_DIR x0 y0 x1 y1 NAME   (rectangle in MAP_DIR's map px)
Set MAP_OFFSET=ox,oy (map px / F + offset = canvas px, from the canvas.json files) when the canvas is not the
one MAP_DIR was cut from as a whole; the script then searches a window around it. REDRAW_PROMPT names
the prompt file (default p_corridor_empty.txt).
Writes JOIN_DIR/joined.png in place (the first run keeps JOIN_DIR/joined_before_redraw.png) and works in
JOIN_DIR/redraw/NAME/."""
import json, os, shutil, sys
import numpy as np, cv2
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
from heal import draw, broad_match, paste, T, CORE
Image.MAX_IMAGE_PIXELS = None
F = 0.6
# Not DRAW_PROMPT, which may still be set for the waterfront draw (its water prompt turns plazas into ponds).
PROMPT = os.environ.get("REDRAW_PROMPT", "p_corridor_empty.txt")


def main():
    jd, pd, md = sys.argv[1:4]; mx0, my0, mx1, my1 = map(int, sys.argv[4:8]); name = sys.argv[8]
    wd = f"{jd}/redraw/{name}"; os.makedirs(wd, exist_ok=True)
    if not os.path.exists(f"{jd}/joined_before_redraw.png"): shutil.copy(f"{jd}/joined.png", f"{jd}/joined_before_redraw.png")
    art = np.asarray(Image.open(f"{jd}/joined.png").convert("RGB"))     # uint8: windows go to float one at a time
    photo = np.asarray(Image.open(f"{pd}/joined.png").convert("RGB"))
    assert photo.shape == art.shape, "photo join must share the art join's canvas"
    # map px -> canvas px: final.py scaled by F after a crop; find the crop by matching a map crop in the canvas
    m = json.load(open(f"{md}/manifest.json")); TS = m["tileSize"]
    def mpx(x, y):
        c, r = x // TS, y // TS
        return np.asarray(Image.open(f"{md}/z0/{c}_{r}.jpg").convert("L"))
    g = cv2.cvtColor(art, cv2.COLOR_RGB2GRAY)
    base = os.environ.get("MAP_OFFSET")      # "ox,oy": map/F + offset = canvas, before the terrain shift (see README)
    best = (-1, 0, 0)
    for tx in sorted({(mx0 + mx1) // 2 // TS, mx0 // TS, (mx1 - 1) // TS}):
        for ty in sorted({(my0 + my1) // 2 // TS, my0 // TS, (my1 - 1) // TS}):
            cx, cy = tx * TS, ty * TS
            try: tpl = cv2.resize(mpx(cx, cy), None, fx=1 / F, fy=1 / F, interpolation=cv2.INTER_CUBIC)
            except FileNotFoundError: continue
            if tpl.std() < 12: continue                       # fog or open water: nothing to match on
            if base:   # flattening moves rows by terrain height, so search a window around the base offset
                bx, by = map(float, base.split(",")); pad = 800
                x0w, y0w = max(int(cx / F + bx) - pad, 0), max(int(cy / F + by) - pad, 0)
                win = g[y0w:y0w + tpl.shape[0] + 2 * pad, x0w:x0w + tpl.shape[1] + 2 * pad]
            else:      # the canvas row of a map row is map_y / F plus an offset; search near it on a tall canvas
                x0w, y0w = 0, 0 if g.shape[0] < 15000 else max(0, int(cy / F) - 3000)
                win = g[y0w:] if g.shape[0] < 15000 else g[y0w:y0w + 6000 + tpl.shape[0]]
            if win.shape[0] < tpl.shape[0] or win.shape[1] < tpl.shape[1]: continue
            r = cv2.matchTemplate(win, tpl, cv2.TM_CCOEFF_NORMED); _, mv, _, ml = cv2.minMaxLoc(r)
            if mv > best[0]: best = (mv, ml[0] + x0w - cx / F, ml[1] + y0w - cy / F)
    mv, ox, oy = best
    print(f"map->canvas offset {ox:.1f},{oy:.1f} (match {mv:.3f})")
    # near a known offset a weaker match will do: the terrain shift varies a little inside one tile
    assert mv > (0.6 if base else 0.8), "could not place the map in the canvas"
    if base:   # a weak match far from the given offset is likely the wrong block
        bx, by = map(float, base.split(","))
        print(f"  {ox - bx:+.0f},{oy - by:+.0f} px from MAP_OFFSET")
        assert mv > 0.8 or (abs(ox - bx) < 150 and abs(oy - by) < 400), "weak match far from MAP_OFFSET: check the offset"
    X0, Y0, X1, Y1 = [int(round(v)) for v in (mx0 / F + ox, my0 / F + oy, mx1 / F + ox, my1 / F + oy)]
    H, W = g.shape
    X0, Y0, X1, Y1 = max(X0, 0), max(Y0, 0), min(X1, W), min(Y1, H)
    bad = np.zeros((H, W), bool); bad[Y0:Y1, X0:X1] = True
    step = 2 * CORE - 20
    xs = list(range(X0 + CORE, max(X1 - CORE, X0 + CORE) + 1, step)) or [(X0 + X1) // 2]
    ys = list(range(Y0 + CORE, max(Y1 - CORE, Y0 + CORE) + 1, step)) or [(Y0 + Y1) // 2]
    if xs[-1] + CORE < X1: xs.append(X1 - CORE)
    if ys[-1] + CORE < Y1: ys.append(Y1 - CORE)
    cur = art.copy()
    for i, (ccx, ccy) in enumerate([(x, y) for y in ys for x in xs]):
        x0 = min(max(ccx - T // 2, 0), W - T); y0 = min(max(ccy - T // 2, 0), H - T)
        inp, out = f"{wd}/in_{i:02d}.png", f"{wd}/out_{i:02d}.png"
        if not os.path.exists(inp): Image.fromarray(photo[y0:y0 + T, x0:x0 + T]).save(inp)
        draw(os.path.abspath(inp), os.path.abspath(out), PROMPT)
        if not os.path.exists(out): print(f"window {i}: no drawing"); continue
        new = np.asarray(Image.open(out).convert("RGB").resize((T, T)), np.float32)
        new = broad_match(new, art[y0:y0 + T, x0:x0 + T].astype(np.float32))
        edges = (x0 == 0, y0 == 0, x0 + T == W, y0 + T == H)
        win, take = paste(cur[y0:y0 + T, x0:x0 + T].astype(np.float32), new, bad[y0:y0 + T, x0:x0 + T], edges)
        cur[y0:y0 + T, x0:x0 + T] = np.clip(win + 0.5, 0, 255).astype(np.uint8)
        print(f"window {i} at {x0},{y0}: took {take.mean():.0%}", flush=True)
    Image.fromarray(cur).save(f"{jd}/joined.png")
    pad = 200
    ya, xa = max(Y0 - pad, 0), max(X0 - pad, 0)
    vis = np.hstack([art[ya:Y1 + pad, xa:X1 + pad], cur[ya:Y1 + pad, xa:X1 + pad]])
    Image.fromarray(vis).resize((vis.shape[1] // 3, vis.shape[0] // 3)).save(f"{wd}/before_after.jpg", quality=82)
    json.dump({"map_rect": [mx0, my0, mx1, my1], "canvas_rect": [X0, Y0, X1, Y1], "offset": [ox, oy]}, open(f"{wd}/meta.json", "w"))


if __name__ == "__main__":
    main()
