"""Put back tree canopy (and its dark outline) that an edit painted over, from the art before the edit.
  keep_trees.py BEFORE.png IN.png OUT.png POLY [POLY ...]      (frame px; POLY is x,y:x,y:x,y...)
Inside the polygons, each px that is canopy in BEFORE (green leaves, grown 2 px to take the outline) is taken from
BEFORE; the rest stays as IN. Use it after lane_trim.py carry runs a lane under a street tree."""
import sys
import numpy as np, cv2
from PIL import Image


def main():
    b = np.array(Image.open(sys.argv[1]).convert("RGB")); a = np.array(Image.open(sys.argv[2]).convert("RGB"))
    H, W = a.shape[:2]; m = np.zeros((H, W), np.uint8)
    for s in sys.argv[4:]:
        cv2.fillPoly(m, [np.array([[int(v) for v in p.split(",")] for p in s.split(":")], np.int32)], 1)
    r, g, bl = [b[..., k].astype(int) for k in range(3)]
    leaf = (g > r + 12) & (g > bl + 12) & (g < 200)
    leaf = cv2.morphologyEx(leaf.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(leaf, connectivity=8)
    leaf = ((st[:, 4] >= 400)[lab] & (lab > 0)).astype(np.uint8)          # canopies, not thin green strips
    leaf = cv2.morphologyEx(leaf, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    leaf = cv2.dilate(leaf, np.ones((5, 5), np.uint8)).astype(bool) & m.astype(bool)
    a[leaf] = b[leaf]
    Image.fromarray(a).save(sys.argv[3])
    print(f"kept {int(leaf.sum())} canopy px")


if __name__ == "__main__":
    main()
