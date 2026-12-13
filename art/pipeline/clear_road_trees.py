"""Clear trees standing in a street's roadway, for a street that runs up the screen.
  clear_road_trees.py ART.png PHOTO_IN.png PHOTO_OUT.png x0 y0 x1 y1 [x0 y0 x1 y1 ...]
Boxes are canvas px, the roadway inside the curbs. The trees are found in the art (a tree counts when its
canopy's centre is inside a box, so sidewalk trees overhanging the curb stay); their canopy, outline, trunk
and cast shadow, grown by a margin for the photo's softer edges, are filled in the PHOTO column by column
from the unmasked pixels above and below (lane lines run up the screen, so they carry straight through).
The cleaned photo is what redraw_region.py then gives the model, so the redraw shows open road there."""
import sys
import numpy as np, cv2
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
P = 80          # context around each box
REACH = 120     # rows each way the column fill looks for unmasked pixels
GROW = 13       # the photo's trees and shadows spread wider than the drawn ones


def tree_mask(art, X0, Y0, X1, Y1):
    x0, y0, x1, y1 = max(X0 - P, 0), max(Y0 - P, 0), min(X1 + P, art.shape[1]), min(Y1 + P, art.shape[0])
    c = art[y0:y1, x0:x1].astype(np.int16)
    r, g, b = c[..., 0], c[..., 1], c[..., 2]
    green = ((g > r + 12) & (g > b + 4)) | ((g > r + 5) & (g > b + 15) & (g < 140))
    green = cv2.morphologyEx(green.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    n, lab, st, cen = cv2.connectedComponentsWithStats(green, 8)
    keep = np.zeros_like(green)
    for i in range(1, n):
        cx, cy = cen[i]
        if st[i, cv2.CC_STAT_AREA] > 60 and X0 - x0 <= cx < X1 - x0 and Y0 - y0 <= cy < Y1 - y0: keep[lab == i] = 1
    v = c.max(2); s = v - c.min(2)
    canopy = cv2.dilate(keep, np.ones((7, 7), np.uint8)).astype(bool)
    below = cv2.dilate(keep, cv2.getStructuringElement(cv2.MORPH_RECT, (9, 61)), anchor=(4, 0)).astype(bool)
    trunk = below & ((v < 110) | ((r > g + 10) & (g > b) & (v < 170)))
    near = cv2.dilate(keep, np.ones((81, 81), np.uint8)).astype(bool)
    road = (s < 14) & (v > 140) & (v < 205) & ~canopy
    rv = np.median(v[road]) if road.any() else 170
    shadow = near & (s < 22) & (v < rv - 14) & (v > 60)
    m = cv2.dilate((canopy | trunk | shadow).astype(np.uint8), np.ones((GROW, GROW), np.uint8)).astype(bool)
    inside = np.zeros_like(m); inside[Y0 - y0:Y1 - y0, X0 - x0:X1 - x0] = True
    return (x0, y0, x1, y1), m & inside, int(keep.sum())


def fill(img, win, m):
    x0, y0, x1, y1 = win
    c = img[y0:y1, x0:x1].astype(np.int16); out = c.copy(); left = np.zeros(m.shape, np.uint8); H = c.shape[0]
    for col in range(c.shape[1]):
        ok = ~m[:, col]
        for rr in np.where(m[:, col])[0]:
            lo, hi = max(rr - REACH, 0), min(rr + REACH, H)
            seg = ok[lo:hi]
            if seg.sum() >= 12: out[rr, col] = np.median(c[lo:hi, col][seg], axis=0)
            else: left[rr, col] = 1
    o8 = np.clip(out, 0, 255).astype(np.uint8)
    if left.any(): o8 = cv2.inpaint(o8, left, 5, cv2.INPAINT_TELEA)
    img[y0:y1, x0:x1] = o8


def main():
    art_p, pin, pout = sys.argv[1:4]; boxes = list(map(int, sys.argv[4:]))
    art = np.asarray(Image.open(art_p).convert("RGB")); photo = np.array(Image.open(pin).convert("RGB"))
    for i in range(0, len(boxes), 4):
        win, m, n = tree_mask(art, *boxes[i:i + 4])
        fill(photo, win, m)
        print("box", boxes[i:i + 4], "drawn tree px", n, "photo px filled", int(m.sum()))
    Image.fromarray(photo).save(pout)


if __name__ == "__main__":
    main()
