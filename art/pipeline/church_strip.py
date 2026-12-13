"""Church to Duboce (one-off), after clear_road_trees.py merge: the old median planter strips that held the
roadway trees become the redraw's road too, so no tan or brick fragment is left between the lanes.
  church_strip.py MERGED.png REDRAW.png OUT.png
Every number is a pixel of today's Market canvas (3485 x 39627); it checks the size and stops on a mismatch."""
import sys
import numpy as np, cv2
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
SIZE = (3485, 39627)
STRIPS = ((8880, 9110, 1618, 1702), (8880, 9140, 1618, 1732), (8880, 9440, 1634, 1680))   # (y0, y1, x0, x1): the tan strips and the brick one below
TAN = (8895, 8990, 1695, 1745)            # where the redraw itself copied a tan corner from its input


def main():
    if len(sys.argv) != 4: sys.exit(__doc__)
    mi, ri = Image.open(sys.argv[1]), Image.open(sys.argv[2])
    if mi.size != SIZE or ri.size != SIZE: sys.exit(f"both canvases must be {SIZE}")
    n = np.array(mi.convert("RGB")); r = np.asarray(ri.convert("RGB"))
    m = np.zeros(n.shape[:2], np.float32)
    for y0, y1, x0, x1 in STRIPS: m[y0:y1, x0:x1] = 1
    w = cv2.GaussianBlur(m, (0, 0), 3)[..., None]
    n = np.clip(r * w + n * (1 - w), 0, 255).astype(np.uint8)
    y0, y1, x0, x1 = TAN
    c = n[y0:y1, x0:x1].astype(int)
    tan = cv2.dilate(((c[..., 0] > c[..., 2] + 25) & (c[..., 1] > c[..., 2] + 10)).astype(np.uint8), np.ones((5, 5), np.uint8))
    n[y0:y1, x0:x1] = cv2.inpaint(n[y0:y1, x0:x1], tan, 5, cv2.INPAINT_TELEA)
    Image.fromarray(n).save(sys.argv[3])


if __name__ == "__main__":
    main()
