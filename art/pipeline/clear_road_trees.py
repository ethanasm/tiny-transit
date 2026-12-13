"""Clear trees standing in a street's roadway, for a street that runs up the screen. Boxes are canvas px, the
roadway inside the curbs; a tree counts when its canopy's centre is inside a box, so sidewalk trees that overhang the curb
stay; ROAD_RING (below) also keeps trees on plazas, planters and islands inside a box. Each tree's canopy, outline, trunk (below the canopy in this oblique view) and the shadow it casts
on the road make the mask.
  clear_road_trees.py photo ART.png PHOTO_IN.png PHOTO_OUT.png BOX...   the photo with those trees filled column by
      column from the road above and below (lane lines run up the screen, so they carry straight through)
  clear_road_trees.py flat ART.png OUT.png BOX...                       the art with those trees painted flat road grey
  clear_road_trees.py merge ART.png REDRAWN.png OUT.png BOX...          the art, taking REDRAWN only inside the trees'
      mask (feathered), so everything else (plazas, crosswalks, islands) stays as it was
BOX is x0 y0 x1 y1. Either input is given to redraw_region.py as PHOTO_JOIN_DIR/joined.png (it takes a directory),
the canvas it redraws is then merged back over the art. upper Market (README): Church-Duboce from `flat` with
`merge`, Octavia from `photo` with octavia_keep.py (its box takes in a plaza, so it sets ROAD_RING=0.6)."""
import os, sys
import numpy as np, cv2
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
P = 80          # context around each box
REACH = 120     # rows each way the column fill looks for unmasked pixels
GROW = 13       # the photo's trees and shadows spread wider than the drawn ones
# with ROAD_RING set (e.g. 0.6), a tree counts only when that share of the ground around its canopy is road: for a
# box that takes in plazas, planters or islands
ROAD_RING = float(os.environ.get("ROAD_RING", "0"))


def grow_down(m, rows=60):
    """Each pixel of m spread over the `rows` rows below it (and 4 columns each side): where a trunk hangs."""
    return cv2.dilate(m, cv2.getStructuringElement(cv2.MORPH_RECT, (9, rows + 1)), anchor=(4, rows)).astype(bool)


_seed = np.zeros((130, 9), np.uint8); _seed[50, 4] = 1
assert np.flatnonzero(grow_down(_seed)[:, 4]).tolist() == list(range(50, 111)), "grow_down must grow downward"


def tree_mask(art, X0, Y0, X1, Y1, grow=GROW):
    """(window, mask over the whole window, mask clipped to the box, tree px) for one box."""
    x0, y0, x1, y1 = max(X0 - P, 0), max(Y0 - P, 0), min(X1 + P, art.shape[1]), min(Y1 + P, art.shape[0])
    c = art[y0:y1, x0:x1].astype(np.int16)
    r, g, b = c[..., 0], c[..., 1], c[..., 2]
    green = ((g > r + 12) & (g > b + 4)) | ((g > r + 5) & (g > b + 15) & (g < 140))
    green = cv2.morphologyEx(green.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    n, lab, st, cen = cv2.connectedComponentsWithStats(green, 8)
    keep = np.zeros_like(green)
    v = c.max(2); s = v - c.min(2)
    roadlike = (s < 22) & (v > 60) & (v < 200)      # asphalt, lit or in shade; not sidewalk, plaza, brick or lawn
    others = cv2.dilate(green, np.ones((5, 5), np.uint8)).astype(bool)
    ring_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31))
    for i in range(1, n):
        cx, cy = cen[i]
        if st[i, cv2.CC_STAT_AREA] <= 60 or not (X0 - x0 <= cx < X1 - x0 and Y0 - y0 <= cy < Y1 - y0): continue
        comp = (lab == i).astype(np.uint8)
        ring = cv2.dilate(comp, ring_k).astype(bool) & ~others
        if not ROAD_RING or (ring.any() and roadlike[ring].mean() >= ROAD_RING): keep[comp.astype(bool)] = 1   # a tree standing on road
    canopy = cv2.dilate(keep, np.ones((7, 7), np.uint8)).astype(bool)
    below = grow_down(keep)
    trunk = below & ((v < 110) | ((r > g + 10) & (g > b) & (v < 170)))
    near = cv2.dilate(keep, np.ones((81, 81), np.uint8)).astype(bool)
    road = (s < 14) & (v > 140) & (v < 205) & ~canopy
    rv = np.median(v[road]) if road.any() else 170
    shadow = near & (s < 22) & (v < rv - 14) & (v > 60)
    full = cv2.dilate((canopy | trunk | shadow).astype(np.uint8), np.ones((grow, grow), np.uint8)).astype(bool)
    inside = np.zeros_like(full); inside[Y0 - y0:Y1 - y0, X0 - x0:X1 - x0] = True
    return (x0, y0, x1, y1), full, full & inside, int(keep.sum())


def fill(img, win, full, m):
    """Fill m (inside the box) column by column from pixels outside the whole-window mask."""
    x0, y0, x1, y1 = win
    c = img[y0:y1, x0:x1].astype(np.int16); out = c.copy(); left = np.zeros(m.shape, np.uint8); H = c.shape[0]
    for col in range(c.shape[1]):
        ok = ~full[:, col]
        for rr in np.where(m[:, col])[0]:
            lo, hi = max(rr - REACH, 0), min(rr + REACH, H)
            seg = ok[lo:hi]
            if seg.sum() >= 12: out[rr, col] = np.median(c[lo:hi, col][seg], axis=0)
            else: left[rr, col] = 1
    o8 = np.clip(out, 0, 255).astype(np.uint8)
    if left.any(): o8 = cv2.inpaint(o8, left, 5, cv2.INPAINT_TELEA)
    img[y0:y1, x0:x1] = o8


def boxes_of(args):
    b = list(map(int, args)); assert b and len(b) % 4 == 0, "boxes are x0 y0 x1 y1"
    return [b[i:i + 4] for i in range(0, len(b), 4)]


def load(p): return np.array(Image.open(p).convert("RGB"))


def main():
    if len(sys.argv) < 4: sys.exit(__doc__)
    mode = sys.argv[1]
    if mode == "photo":
        art, photo = load(sys.argv[2]), load(sys.argv[3]); out = sys.argv[4]; boxes = boxes_of(sys.argv[5:])
        assert art.shape == photo.shape, "the art and the photo must be the same canvas"
        for bx in boxes:
            win, full, m, n = tree_mask(art, *bx); fill(photo, win, full, m)
            print("box", bx, "drawn tree px", n, "photo px filled", int(m.sum()))
        Image.fromarray(photo).save(out)
    elif mode == "flat":
        art = load(sys.argv[2]); out = sys.argv[3]; res = art.copy()
        for bx in boxes_of(sys.argv[4:]):
            (x0, y0, x1, y1), full, m, n = tree_mask(art, *bx, grow=7)
            c = res[y0:y1, x0:x1]; v = c.max(2).astype(int); s = v - c.min(2)
            road = (s < 14) & (v > 140) & (v < 205) & ~full
            c[m] = np.median(c[road], axis=0).astype(np.uint8)
            print("box", bx, "tree px", n, "painted", int(m.sum()))
        Image.fromarray(res).save(out)
    elif mode == "merge":
        art, red = load(sys.argv[2]), load(sys.argv[3]); out = sys.argv[4]
        assert art.shape == red.shape, "the art and the redraw must be the same canvas"
        res = art.copy()
        for bx in boxes_of(sys.argv[5:]):
            (x0, y0, x1, y1), full, m, n = tree_mask(art, *bx, grow=21)
            w = cv2.GaussianBlur(m.astype(np.float32), (0, 0), 4)[..., None]
            res[y0:y1, x0:x1] = np.clip(red[y0:y1, x0:x1] * w + art[y0:y1, x0:x1] * (1 - w), 0, 255).astype(np.uint8)
            print("box", bx, "tree px", n, "taken from the redraw", int((w[..., 0] > 0.5).sum()))
        Image.fromarray(res).save(out)
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
