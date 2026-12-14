"""Paint the bay flat again after the SoMa frames are joined.  soma_water.py JOIN LAYOUT CAPTURES [ERODE]

The join heals every seam between frames with the model, and over open water between the SoMa water frames it drew
blocks of houses floating in the bay. Each water frame already knows its water (side/NAME/water.png, from the
photo): this warps those masks onto the join's canvas exactly as compose.py warps the art, and wherever every
frame that covers a canvas px says water there, and at least one water frame covers it, the px becomes the flat
water colour. A frame with no water mask counts as land. The masks are eroded by ERODE px (default 12) first, so
the shore, piers and the bridge keep their drawn edge. JOIN/joined.png is changed in place; JOIN/water_before.png
keeps the box as it was before the first run (a rerun leaves it alone), so pasting it back at the box printed undoes it."""
import json, os, sys
import cv2
import numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rectify  # noqa: E402
from compose import warp  # noqa: E402

Image.MAX_IMAGE_PIXELS = None
WATER = np.array([118, 178, 204], np.uint8)


def main():
    jd, layout, caps = sys.argv[1:4]
    erode = int(sys.argv[4]) if len(sys.argv) > 4 else 12
    cv = json.load(open(f"{jd}/canvas.json"))
    lay = {f["name"]: f for f in json.load(open(layout))["frames"]}
    names = [c["name"] for c in json.load(open(caps))["caps"]]
    H = rectify.H_frame_to_par()
    placed = []
    for n in names:
        d = os.path.join(os.path.dirname(caps), n)
        wpath = f"{d}/water.png"
        size = Image.open(f"{d}/art_healed.png").size
        wm = np.asarray(Image.open(wpath).convert("L")) if os.path.exists(wpath) else np.zeros(size[::-1], np.uint8)
        wm = wm.copy()                                   # water.png fades to 0 over its outer 3 px: that is the frame's
        wm[:3] = wm[3]; wm[-3:] = wm[-4]                 # rim, not a shore, so carry the px inside it out to the edge
        wm[:, :3] = wm[:, 3:4]; wm[:, -3:] = wm[:, -4:-3]
        if erode:
            # the frame's own border is not a shore: past it the mask counts as water, so the edge is not eroded
            wm = cv2.erode(wm, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * erode + 1, 2 * erode + 1)),
                           borderType=cv2.BORDER_CONSTANT, borderValue=255)
        _, m, (ox, oy) = warp(np.zeros(wm.shape + (3,), np.uint8), H)   # the art's placement and coverage
        # the mask itself is warped with its edge repeated outward: with a zero border the warp dims its last px, and
        # the rectifying stretch carries that dim rim past the 3 px compose trims, which left lines of art in the bay
        Tm = np.array([[1, 0, -ox], [0, 1, -oy], [0, 0, 1]], float) @ H
        w = cv2.warpPerspective(wm, Tm, m.shape[::-1], flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        x = int(round(lay[n]["x"])) + ox - cv["x0"]; y = int(round(lay[n]["y"])) + oy - cv["y0"]
        placed.append((n, w > 127, m > 0, x, y, os.path.exists(wpath)))
    X0 = max(0, min(p[3] for p in placed)); Y0 = max(0, min(p[4] for p in placed))
    X1 = min(cv["w"], max(p[3] + p[1].shape[1] for p in placed)); Y1 = min(cv["h"], max(p[4] + p[1].shape[0] for p in placed))
    water = np.ones((Y1 - Y0, X1 - X0), bool); wet = np.zeros_like(water); covered = np.zeros_like(water)
    for n, wmask, cover, x, y, has in placed:
        sx0, sy0 = max(x, X0), max(y, Y0); sx1, sy1 = min(x + wmask.shape[1], X1), min(y + wmask.shape[0], Y1)
        if sx1 <= sx0 or sy1 <= sy0: continue
        c = cover[sy0 - y:sy1 - y, sx0 - x:sx1 - x]; w = wmask[sy0 - y:sy1 - y, sx0 - x:sx1 - x]
        sub = water[sy0 - Y0:sy1 - Y0, sx0 - X0:sx1 - X0]
        sub &= ~c | w                                     # a covering frame that says land vetoes the px
        covered[sy0 - Y0:sy1 - Y0, sx0 - X0:sx1 - X0] |= c
        if has: wet[sy0 - Y0:sy1 - Y0, sx0 - X0:sx1 - X0] |= c & w
    paint = water & wet
    # thin slivers between the warped frames belong to no frame (compose trims each frame's rim) and hold only the
    # join's heal: where water closes over such a sliver it is water too; covered px are never added this way, so a
    # thin pier between two stretches of water stays
    close = cv2.morphologyEx(paint.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (41, 41))) > 0
    print(f"slivers: {(close & ~covered & ~paint).sum()} px")
    paint |= close & ~covered
    im = Image.open(f"{jd}/joined.png").convert("RGB")
    box = np.asarray(im.crop((X0, Y0, X1, Y1))).copy()
    if not os.path.exists(f"{jd}/water_before.png"):     # the first run's copy is the undo; a rerun must not replace it
        Image.fromarray(box).save(f"{jd}/water_before.png")
    changed = paint & np.any(box != WATER, axis=2)
    box[paint] = WATER
    im.paste(Image.fromarray(box), (X0, Y0))
    im.save(f"{jd}/joined.png")
    print(f"box {X0},{Y0} {X1 - X0}x{Y1 - Y0}: {paint.sum()} px are water, {changed.sum()} of them repainted")


if __name__ == "__main__":
    main()
