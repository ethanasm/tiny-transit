"""Market & Octavia (one-off): take a redraw on the roadway and keep the art's plaza, brick and the trees on them.
  octavia_keep.py ART.png REDRAW.png OUT.png
ART is the Market canvas before the redraw, REDRAW the same canvas after redraw_region.py redrew the block from the
photo with its roadway trees removed (clear_road_trees.py photo). The redraw paved the plaza south of the
intersection and drew a bush on it; this takes the redraw where it changed the art, except the plaza and the right
sidewalk (their warm paint and the trees standing on them come from the art) and any tree the redraw invented there.
Trees on the roadway (clear_road_trees.tree_mask with ROAD_RING=0.6) always go. Every number is a pixel of today's
Market canvas (the join behind PR 27's map, 3485 x 39627); it checks the size and stops on a mismatch."""
import os, sys
import numpy as np, cv2
from PIL import Image
os.environ.setdefault("ROAD_RING", "0.6")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import clear_road_trees as t
Image.MAX_IMAGE_PIXELS = None
SIZE = (3485, 39627)
X0, Y0, X1, Y1 = 1540, 13640, 1920, 14360     # the window the redraw may have changed
TREES = (1590, 13720, 1880, 14060)            # where the roadway trees are looked for
PLAZA_ROW, PLAZA_COL = 465, 280               # window rows below / columns right of these are plaza or sidewalk


def main():
    if len(sys.argv) != 4: sys.exit(__doc__)
    ai, ri = Image.open(sys.argv[1]), Image.open(sys.argv[2])
    if ai.size != SIZE or ri.size != SIZE: sys.exit(f"both canvases must be {SIZE}")
    art = np.array(ai.convert("RGB")); red = np.asarray(ri.convert("RGB"))
    o = art[Y0:Y1, X0:X1].astype(np.int16); r = red[Y0:Y1, X0:X1].astype(np.int16)
    changed = cv2.morphologyEx((np.abs(o - r).max(2) > 6).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    R, G, B = o[..., 0], o[..., 1], o[..., 2]
    warm = (R > G + 25) & (G > B + 8)                                    # plaza, brick, red curb
    green = ((G > R + 12) & (G > B + 4)) | ((G > R + 5) & (G > B + 15) & (G < 140))
    (wx0, wy0, wx1, wy1), _, road_trees, _ = t.tree_mask(art, *TREES)
    full = np.zeros(art.shape[:2], bool); full[wy0:wy1, wx0:wx1] = road_trees
    keep_green = green & ~cv2.dilate(full[Y0:Y1, X0:X1].astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool)
    rows, cols = np.mgrid[0:o.shape[0], 0:o.shape[1]]
    plaza = (rows > PLAZA_ROW) | (cols > PLAZA_COL)
    kg = np.zeros_like(keep_green)            # a tree is kept whole when its centre is on the plaza or the sidewalk
    n, lab, st, cen = cv2.connectedComponentsWithStats(keep_green.astype(np.uint8), 8)
    for i in range(1, n):
        cx, cy = cen[i]
        if cy > PLAZA_ROW + 15 or cx > PLAZA_COL: kg[lab == i] = True
    dropped = cv2.dilate((green & ~kg).astype(np.uint8), np.ones((7, 7), np.uint8)).astype(bool)
    restore = ((cv2.dilate((warm & plaza).astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool) & ~dropped)
               | cv2.dilate(kg.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool)).astype(np.uint8)
    n, lab, st, _ = cv2.connectedComponentsWithStats(restore, 8)
    for i in range(1, n):
        if st[i, cv2.CC_STAT_AREA] < 150: restore[lab == i] = 0
    Rr, Gr, Br = r[..., 0], r[..., 1], r[..., 2]
    invented = ((Gr > Rr + 12) & (Gr > Br + 4)) & ~green & plaza          # trees the redraw drew where the art had none
    restore |= cv2.dilate(invented.astype(np.uint8), np.ones((15, 15), np.uint8))
    w = cv2.GaussianBlur((changed.astype(bool) & ~restore.astype(bool)).astype(np.float32), (0, 0), 3)[..., None]
    art[Y0:Y1, X0:X1] = np.clip(r * w + o * (1 - w), 0, 255).astype(np.uint8)
    Image.fromarray(art).save(sys.argv[3])
    print("octavia: redraw taken on", int((w[..., 0] > 0.5).sum()), "px")


if __name__ == "__main__":
    main()
