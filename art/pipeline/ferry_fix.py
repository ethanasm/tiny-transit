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
BOXES = (("9800", "7030", "11470", "8831"),    # south of the plaza: stops short of the road strip beside the plaza
         ("11560", "7300", "15000", "8831"))   # from the plaza to Pier 1, below the Ferry Building's promenade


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
    a = np.array(Image.open(p).convert("RGB")); o = np.asarray(Image.open(bak).convert("RGB"))
    for x in range(12440, 13800):           # everything above the promenade's seaward edge is as it was
        a[7240:edge(x) + 6, x] = o[7240:edge(x) + 6, x]
    for x in range(13128, 13256):           # the landing ramp at the foot of the Ferry Building
        a[edge(x) + 4:7432, x] = WATER
    a[7383:7424, 13676:13756] = WATER       # the gangway head at its north corner
    a[7114:7346, 11258:11354] = WATER       # a south ferry pier's walkway and shed end, north of the plaza
    a[7132:7346, 11340:11376] = WATER       # and the corner of the slip wall beside it, below its top run
    for y in range(7480, 7592):             # the root of the broken pier's ramp, off the plaza's east seawall
        x0 = int(12430 - (y - 7380) * 0.36) + 3
        a[y, x0:12440] = WATER
    # the shade the south ferry piers cast in the slip beside the plaza road: water-coloured px only, so the slip
    # wall (from x 11518) stays
    c = a[7140:8100, 11380:11522].astype(np.int16)
    a[7140:8100, 11380:11522][(c[..., 2] > c[..., 0] + 35) & (c[..., 1] > c[..., 0] + 20)] = WATER
    Image.fromarray(a).save(p)
    print("ferry building front cleared")


if __name__ == "__main__":
    main()
