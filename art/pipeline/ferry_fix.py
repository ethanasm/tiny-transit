"""The Ferry Building as the shore's edge: clear the floats, gangway piers, pier stubs and the south ferry piers
off the waterfront canvas (clear_floats.py), keep the Ferry Building's promenade whole, and clear the bits left
hanging on the shore.  ferry_fix.py JOINED.png   (in place; keeps JOINED_before_floats.png)
Every number here is a pixel of today's waterfront canvas (the join behind the map of PR 52, 16994 x 8831). The
script checks the canvas size and a Ferry Building roof pixel before it writes; after a new join, find the places
again rather than run it."""
import os, shutil, subprocess, sys
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
HERE = os.path.dirname(os.path.abspath(__file__))
WATER = np.array([118, 178, 204], np.uint8)
SIZE = (16994, 8831)
ROOF = ((7010, 13300), (154, 155, 160))   # (row, col) on the Ferry Building's roof, and its colour there
BOXES = (("9825", "7030", "11470", "8831", "45", "tl"),     # south of the plaza, east of the pier at x 9820: stops short of the
                                                           # road strip beside the plaza, so its right edge is not shore
         ("11560", "7300", "15000", "8831", "45", "tlr"))  # from the plaza to Pier 1, below the Ferry Building's promenade


def edge(x):
    """The row of the Ferry Building promenade's seaward edge at canvas column x."""
    return int(7245 + (x - 12480) * 0.1)


def main():
    if len(sys.argv) != 2: sys.exit(__doc__)
    p = sys.argv[1]; bak = os.path.splitext(p)[0] + "_before_floats.png"
    im = Image.open(p)
    if im.size != SIZE: sys.exit(f"{p} is {im.size}, not the {SIZE} canvas these numbers belong to")
    px = np.asarray(im.convert("RGB"))[ROOF[0]]
    if np.abs(px.astype(int) - ROOF[1]).max() > 12: sys.exit(f"{p} has {px} where the Ferry Building's roof should be")
    if not os.path.exists(bak): shutil.copy(p, bak)
    elif Image.open(bak).size != SIZE: sys.exit(f"{bak} is from another canvas: move it aside")
    for box in BOXES:
        subprocess.run([sys.executable, f"{HERE}/clear_floats.py", p, p, *box], check=True)
    a = np.array(Image.open(p).convert("RGB")); o = np.asarray(Image.open(bak).convert("RGB"))  # o: as before
    for x in range(12440, 13800):           # everything above the promenade's seaward edge is as it was
        a[7240:edge(x) + 6, x] = o[7240:edge(x) + 6, x]
    for x in range(13128, 13256):           # the landing ramp at the foot of the Ferry Building
        a[edge(x) + 4:7432, x] = WATER
    a[7383:7424, 13676:13756] = WATER       # the gangway head at its north corner
    a[7114:7346, 11258:11354] = WATER       # a south ferry pier's walkway and shed end, north of the plaza
    a[7132:7346, 11340:11376] = WATER       # and the corner of the slip wall beside it, below its top run
    # the plaza's east seawall: main's sidewalk edge and curb along its line, copied from 130 rows up across the
    # broken pier's ramp, which joined it there, and water seaward of it
    for y in range(7270, 7656):
        xe = int(round(12477 - 0.385 * (y - 7264)))
        sy, dx = (y - 130, int(round(0.385 * 130))) if 7476 <= y < 7600 else (y, 0)
        a[y, xe - 28:xe + 3] = o[sy, xe - 28 + dx:xe + 3 + dx]
        a[y, xe + 3:xe + 80] = WATER
    # the root of the gangway pier off the plaza's south-east corner: seaward of the road's curb, above the
    # plaza's south-east edge
    for y in range(7820, 8000):             # along the curb to the corner tree, then to the plaza's corner
        xl = int(12282 - 0.27 * (y - 7820)) if y < 7880 else int(12266 - 0.6 * (y - 7880))
        for x in range(xl, 12350):
            if y < 7978 + (x - 12209) * 0.68: a[y, x] = WATER
    # the ferry gates' landing: a curb where it now meets the water
    for x in range(13128, 13256):
        a[edge(x) + 1:edge(x) + 4, x] = (232, 232, 234)
        a[edge(x) + 4, x] = (70, 72, 78)
    a[7384:7412, 13740:13790] = WATER       # the wall sliver below the gangway head
    # the south ferry piers' stems, below the promenade's curb line where each met it
    land = lambda blk: ~((blk[..., 2].astype(int) > blk[..., 0] + 35) & (blk[..., 1].astype(int) > blk[..., 0] + 20))
    a[7012:7040, 10264:10362] = WATER
    a[7068:7132, 10765:10868] = WATER
    # under the apron east of them: the dashes below its brown paint
    for x in range(10950, 11256):
        col = a[7040:7125, x].astype(int)
        brown = np.flatnonzero((col[:, 0] > col[:, 1] + 30) & (col[:, 1] > col[:, 2]))
        if brown.size:
            y = 7040 + brown.max() + 3
            seg = a[y:7125, x]; seg[land(seg[None])[0]] = WATER
    # the shade the south ferry piers cast in the slip beside the plaza road: water-coloured px only, so the slip
    # wall stays
    c = a[7140:8100, 11380:11545].astype(np.int16)
    a[7140:8100, 11380:11545][(c[..., 2] > c[..., 0] + 35) & (c[..., 1] > c[..., 0] + 20)] = WATER
    Image.fromarray(a).save(p)
    print("ferry building front cleared")


if __name__ == "__main__":
    main()
