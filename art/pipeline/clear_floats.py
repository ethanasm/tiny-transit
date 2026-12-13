"""Clear the floats, gangways, pier stubs and moored boats off a stretch of shore, so the shore is the edge.
  clear_floats.py JOINED.png OUT.png x0 y0 x1 y1 [RADIUS]   (canvas px; the box starts just seaward of the shore road)
Land in the box is opened with a disc of RADIUS (default 45): anything narrower than its diameter, 2 x RADIUS + 1
px (gangways, pier stubs), falls away, and whatever is then cut off from the land along the box's top, left and
right edges (pontoons, pier-end sheds, boats) goes too. Land the box clips at those edges is shore and stays, so
start the box on open water where a shore strip runs beside it. The Ferry Building, the plaza blocks and the big piers stay. Removed things, the dark outline and
shadow they cast on the water, and any shaded water in the box become the flat water colour that the page's
water layer animates (side/water_frame.py)."""
import sys
import numpy as np, cv2
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
WATER = np.array([118, 178, 204], np.uint8)


def fill_holes(m):
    """m with every region it encloses filled (what a flood from the box's edge cannot reach)."""
    h, w = m.shape; f = (m > 0).astype(np.uint8) * 255
    pad = np.zeros((h + 2, w + 2), np.uint8); pad[1:-1, 1:-1] = f
    flood = pad.copy(); mask = np.zeros((h + 4, w + 4), np.uint8)
    cv2.floodFill(flood, mask, (0, 0), 128)
    return ((flood[1:-1, 1:-1] != 128)).astype(np.uint8)


def main():
    if len(sys.argv) < 7: sys.exit(__doc__)
    src, out = sys.argv[1:3]; X0, Y0, X1, Y1 = map(int, sys.argv[3:7]); R = int(sys.argv[7]) if len(sys.argv) > 7 else 45
    a = np.array(Image.open(src).convert("RGB"))
    c = a[Y0:Y1, X0:X1].astype(np.int16)
    r, g, b = c[..., 0], c[..., 1], c[..., 2]
    water = (b > r + 35) & (g > r + 20)
    land = (~water).astype(np.uint8)
    land = cv2.morphologyEx(land, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    land = fill_holes(land)   # blue glass and shaded courtyards inside a building are not water
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * R + 1, 2 * R + 1))
    opened = cv2.morphologyEx(land, cv2.MORPH_OPEN, k)
    n, lab = cv2.connectedComponents(opened, connectivity=8)
    shore = (set(np.unique(lab[0, :])) | set(np.unique(lab[:, 0])) | set(np.unique(lab[:, -1]))) - {0}
    if not shore: sys.exit("no land along the box's top or sides: move the box so it starts on the shore")
    main = np.isin(lab, list(shore)).astype(np.uint8)
    keep = fill_holes((land.astype(bool) & cv2.dilate(main, np.ones((25, 25), np.uint8)).astype(bool)).astype(np.uint8)).astype(bool)
    # what stays is the land the shore holds on to, filled in where it has holes
    remove = land.astype(bool) & ~keep
    fringe = cv2.dilate(remove.astype(np.uint8), np.ones((15, 15), np.uint8)).astype(bool) & ~keep
    shaded = water & ~keep & ~np.all(c == WATER.astype(np.int16), axis=2)
    paint = fringe | remove | shaded
    a[Y0:Y1, X0:X1][paint] = WATER
    Image.fromarray(a).save(out)
    print("removed px", int(remove.sum()), "shaded water flattened", int((shaded & ~remove).sum()))


if __name__ == "__main__":
    main()
