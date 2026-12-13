"""Clear the floats, gangways, pier stubs and moored boats off a stretch of shore, so the shore is the edge.
  clear_floats.py JOINED.png OUT.png x0 y0 x1 y1 [RADIUS [EDGES]]   (canvas px; the box starts just seaward of the
  shore road; EDGES, default tlr, says which of its top, left and right edges lie on the shore)
Land in the box is opened with a disc of RADIUS (default 45): anything narrower than its diameter, 2 x RADIUS + 1
px (gangways, pier stubs), falls away, and whatever is then cut off from the land along the box's shore edges (EDGES: top, left,
right) (pontoons, pier-end sheds, boats) goes too. Land the box clips at those edges is shore: within
2 x RADIUS + 1 px of the edge, land that runs along it (a promenade under the top edge, a pier's lane beside a
side edge) is kept however thin, so a box edge never cuts it, while a stub poking out across the edge still goes. The Ferry Building, the plaza blocks and the
big piers stay. Removed things, the dark outline and shadow they cast on the water, and any shaded water in the
box become the flat water colour that the page's water layer animates (side/water_frame.py)."""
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
    E = sys.argv[8] if len(sys.argv) > 8 else "tlr"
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
    shore = ((set(np.unique(lab[0, :])) if "t" in E else set()) | (set(np.unique(lab[:, 0])) if "l" in E else set())
             | (set(np.unique(lab[:, -1])) if "r" in E else set())) - {0}
    if not shore: sys.exit("no land along the box's shore edges: move the box so it starts on the shore")
    main = np.isin(lab, list(shore)).astype(np.uint8)
    keep = fill_holes((land.astype(bool) & cv2.dilate(main, np.ones((25, 25), np.uint8)).astype(bool)).astype(np.uint8)).astype(bool)
    # land the box clips: the components of land (before the opening, which would erase a thin clipped strip)
    # touching the top, left or right edge, within one opening diameter of that edge
    D = 2 * R + 1
    nl, ll = cv2.connectedComponents(land, connectivity=8)
    H, W = land.shape
    along_top = cv2.morphologyEx(land, cv2.MORPH_OPEN, np.ones((1, D), np.uint8)).astype(bool)    # runs along the top
    along_side = cv2.morphologyEx(land, cv2.MORPH_OPEN, np.ones((D, 1), np.uint8)).astype(bool)   # runs down a side
    for e, ids, band, run in (("t", ll[0, :], (slice(0, D), slice(None)), along_top),
                              ("l", ll[:, 0], (slice(None), slice(0, D)), along_side),
                              ("r", ll[:, -1], (slice(None), slice(W - D, W)), along_side)):
        if e not in E: continue
        touch = np.isin(ll[band], list(set(np.unique(ids)) - {0}))
        keep[band] |= touch & run[band]
    # what stays is the land the shore holds on to, filled in where it has holes, and the clipped shore
    remove = land.astype(bool) & ~keep
    fringe = cv2.dilate(remove.astype(np.uint8), np.ones((15, 15), np.uint8)).astype(bool) & ~keep
    shaded = water & ~keep & ~np.all(c == WATER.astype(np.int16), axis=2)
    paint = fringe | remove | shaded
    a[Y0:Y1, X0:X1][paint] = WATER
    Image.fromarray(a).save(out)
    print("removed px", int(remove.sum()), "shaded water flattened", int((shaded & ~remove).sum()))


if __name__ == "__main__":
    main()
