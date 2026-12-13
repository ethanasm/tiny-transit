"""Clear trees standing in a street's roadway, for a street that runs up the screen. Boxes are canvas px, the
roadway inside the curbs; a tree counts when its canopy's centre is inside a box, so sidewalk trees that overhang the curb
stay; ROAD_RING (below) also keeps trees on plazas, planters and islands inside a box. Each tree's canopy, outline, trunk (below the canopy in this oblique view) and the shadow it casts
on the road make the mask.
  clear_road_trees.py photo ART.png PHOTO_IN.png PHOTO_OUT.png BOX...   the photo with those trees filled column by
      column from the road above and below (lane lines run up the screen, so they carry straight through)
  clear_road_trees.py flat ART.png OUT.png BOX...                       the art with those trees painted flat road grey
  clear_road_trees.py merge ART.png REDRAWN.png OUT.png BOX...          the art, taking REDRAWN only on the removed
      trees' canopies, trunks and shadows (whole, even past the box's edge) and a few px around them, and never on the
      art's lit warm paint or white lane strokes, so everything else (plazas, crosswalks, islands, lanes) stays;
      paint that runs up the screen is carried through a removed tree, and where the redraw drew a tree the spot
      is filled from around it
Settings, from the environment: CARRY=0 (merge) takes the redraw on every removed tree instead of keeping the
art's paint and carrying it through (on a busy median the carried paint comes out patchy); SPARE="x0,y0,x1,y1;..."
names canvas boxes whose trees always stay; ROAD_RING (below).
BOX is x0 y0 x1 y1. Either input is given to redraw_region.py as PHOTO_JOIN_DIR/joined.png (it takes a directory),
the canvas it redraws is then merged back over the art. upper Market (README): Church-Duboce from `flat` with
`CARRY=0 merge` and church_strip.py, Octavia from `photo` with octavia_keep.py (ROAD_RING 0.6, for its plaza)."""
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
# SPARE="x0,y0,x1,y1;...": canvas boxes whose trees always stay (an island or planter inside a box), by canopy centre
CARRY = os.environ.get("CARRY", "1").lower() not in ("0", "false", "no", "off")   # merge: carry the art's paint through removed trees
SPARE = [tuple(map(int, b.split(","))) for b in os.environ.get("SPARE", "").split(";") if b.strip()]


def grow_down(m, rows=60):
    """Each pixel of m spread over the `rows` rows below it (and 4 columns each side): where a trunk hangs."""
    return cv2.dilate(m, cv2.getStructuringElement(cv2.MORPH_RECT, (9, rows + 1)), anchor=(4, rows)).astype(bool)


_seed = np.zeros((130, 9), np.uint8); _seed[50, 4] = 1
assert np.flatnonzero(grow_down(_seed)[:, 4]).tolist() == list(range(50, 111)), "grow_down must grow downward"


def tree_mask(art, X0, Y0, X1, Y1, grow=GROW, road_ring=None, spare=None, parts=None, wide_shadow=True):
    """(window, mask over the whole window, mask clipped to the box, tree px) for one box. road_ring and spare
    default to ROAD_RING and SPARE. A dict given as parts gets "stays", the window's trees that are not removed.
    Shadow is looked for 120 px right of a tree and 40 up and down; wide_shadow also looks 40 px left and on brick or
    tan, without it only 5 px left, on asphalt only and never on a thin stroke (for a box beside a plaza, whose shade
    and curbs would otherwise count)."""
    road_ring = ROAD_RING if road_ring is None else road_ring
    spare = SPARE if spare is None else spare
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
        if any(a <= cx + x0 < c and b <= cy + y0 < d for a, b, c, d in spare): continue
        comp = (lab == i).astype(np.uint8)
        ring = cv2.dilate(comp, ring_k).astype(bool) & ~others
        if not road_ring or (ring.any() and roadlike[ring].mean() >= road_ring): keep[comp.astype(bool)] = 1   # a tree standing on road
    canopy = cv2.dilate(keep, np.ones((7, 7), np.uint8)).astype(bool)
    below = grow_down(keep)
    trunk = below & ((v < 110) | ((r > g + 10) & (g > b) & (v < 170)))
    # shadows fall to the right of a tree in this art
    near = (cv2.dilate(keep, np.ones((81, 161), np.uint8), anchor=(120, 40)) if wide_shadow
            else cv2.dilate(keep, np.ones((81, 126), np.uint8), anchor=(120, 40))).astype(bool)
    road = (s < 14) & (v > 140) & (v < 205) & ~canopy
    rv = np.median(v[road]) if road.any() else 170
    shadow = near & (((s < 22) & (v < rv - 14) & (v > 60)) | (wide_shadow & (r > g + 10) & (r > b + 20) & (v < 150)))  # on road; on brick or tan
    if not wide_shadow:   # and never a thin stroke (a curb's outline)
        shadow = cv2.morphologyEx(shadow.astype(np.uint8), cv2.MORPH_OPEN, np.ones((7, 7), np.uint8)).astype(bool)
    stays = green.astype(bool) & ~keep.astype(bool)          # trees that stay: never their canopy, outline or trunk
    shadow &= ~cv2.dilate(stays.astype(np.uint8), np.ones((7, 7), np.uint8)).astype(bool)
    shadow &= ~(grow_down(stays.astype(np.uint8)) & ((v < 110) | ((r > g + 10) & (g > b) & (v < 170))))
    full = cv2.dilate((canopy | trunk | shadow).astype(np.uint8), np.ones((grow, grow), np.uint8)).astype(bool)
    if parts is not None: parts["stays"] = stays
    inside = np.zeros_like(full); inside[Y0 - y0:Y1 - y0, X0 - x0:X1 - x0] = True
    return (x0, y0, x1, y1), full, full & inside, int(keep.sum())


MERGE_GROW = 5   # merge takes the redraw this close around a removed tree's canopy, trunk and shadow, no further


def keep_paint(c):
    """Pixels of an art window that merge never takes from a redraw: lit warm paint (plazas, planters, brick, red
    curbs, orange and yellow markings) and white lane strokes, away from any canopy. Trunks and shade are darker."""
    c = c.astype(np.int16); r, g, b = c[..., 0], c[..., 1], c[..., 2]; v = c.max(2); s = v - c.min(2)
    green = ((g > r + 12) & (g > b + 4)) | ((g > r + 5) & (g > b + 15) & (g < 140))
    near_canopy = cv2.dilate(green.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool)
    warm = (r > g + 18) & (r > b + 30) & (v >= 135)
    white = (v > 222) & (s < 28)
    return (warm | white) & ~near_canopy


def carry_paint(A, body, paint, reach=2 * REACH):
    """Paint that runs up the screen (median strips, lane lines, curbs) carried through each removed tree: a run of
    body px in a column whose art 3 px above and 3 px below is paint is filled between the two (a strip that
    changes from tan to brick under a tree changes there).
    Returns (A with those runs filled, the filled px)."""
    out = A.astype(np.float32).copy(); cont = np.zeros(body.shape, bool); warm = np.zeros(body.shape, bool); H = A.shape[0]
    half = np.zeros(body.shape, bool)
    a16 = A.astype(np.int16)
    paint = paint | ((a16[..., 0] > a16[..., 1] + 10) & (a16[..., 0] > a16[..., 2] + 20) & (a16.max(2) > 70))  # shaded brick or tan ends a run too
    for col in range(A.shape[1]):
        bcol = body[:, col]
        if not bcol.any(): continue
        edges = np.flatnonzero(np.diff(np.r_[0, bcol.astype(np.int8), 0]))
        for ra, rb in zip(edges[::2], edges[1::2]):
            ta, tb = ra - 3, rb + 2
            if ta < 0 or tb >= H or rb - ra > reach: continue
            if paint[ta, col] != paint[tb, col]: half[ra:rb, col] = True     # paint at one end only: a strip cut short
            if not (paint[ta, col] and paint[tb, col]): continue
            ca, cb = A[ta, col].astype(np.float32), A[tb, col].astype(np.float32)
            f = np.linspace(0, 1, tb - ta + 1)[:, None]
            out[ta:tb + 1, col] = ca * (1 - f) + cb * f; cont[ta:tb + 1, col] = True
            if min(ca.max() - ca.min(), cb.max() - cb.min()) > 28: warm[ta:tb + 1, col] = True
    # a strip only partly carried (its middle columns run into road under the canopy) would come out striped: a
    # warm carry stays only where it outnumbers the runs within 15 columns that have paint at one end only
    k = np.ones((1, 31), np.float32)
    share = cv2.filter2D(warm.astype(np.float32), -1, k) / np.maximum(cv2.filter2D((warm | half).astype(np.float32), -1, k), 1)
    drop = warm & (share < 0.5)
    out[drop] = A[drop]; cont &= ~drop; warm &= ~drop
    if warm.any():   # each column interpolates its own ends: smooth carried paint along the row so it is not streaked
        wf = warm.astype(np.float32)[..., None]
        sm = cv2.blur(out * wf, (15, 1)) / np.maximum(cv2.blur(wf, (15, 1))[..., None], 1e-3); out[warm] = sm[warm]
    return out, cont


def fill_columns(img, hole):
    """img with each column's runs of hole px interpolated between the px just above and below them (the map's
    strips run up the screen); runs that reach the window's edge are inpainted."""
    out = img.astype(np.float32).copy(); left = np.zeros(hole.shape, np.uint8); H = img.shape[0]
    for col in np.flatnonzero(hole.any(0)):
        edges = np.flatnonzero(np.diff(np.r_[0, hole[:, col].astype(np.int8), 0]))
        for ra, rb in zip(edges[::2], edges[1::2]):
            if ra == 0 or rb >= H: left[ra:rb, col] = 1; continue
            f = np.linspace(0, 1, rb - ra + 2)[1:-1, None]
            out[ra:rb, col] = out[ra - 1, col] * (1 - f) + out[rb, col] * f
    o = np.clip(out, 0, 255).astype(np.uint8)
    o = np.where(hole[..., None], cv2.blur(o, (7, 1)), o)       # soften the column-to-column steps
    return cv2.inpaint(o, left, 5, cv2.INPAINT_TELEA) if left.any() else o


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
            c[m] = np.median(c[road], axis=0).astype(np.uint8) if road.any() else (170, 170, 173)
            print("box", bx, "tree px", n, "painted", int(m.sum()))
        Image.fromarray(res).save(out)
    elif mode == "merge":
        art, red = load(sys.argv[2]), load(sys.argv[3]); out = sys.argv[4]
        assert art.shape == red.shape, "the art and the redraw must be the same canvas"
        res = art.copy()
        for bx in boxes_of(sys.argv[5:]):
            parts = {}
            (x0, y0, x1, y1), body, _, n = tree_mask(art, *bx, grow=MERGE_GROW, parts=parts)
            A = art[y0:y1, x0:x1]; a16 = A.astype(np.int16)
            tint = (a16[..., 1] > a16[..., 0] + 4) & ~parts["stays"]      # a removed canopy's soft green edge
            body = body | (cv2.dilate(body.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool) & tint)
            if CARRY:      # keep the art's paint and carry runs of it through each tree; off: the redraw's road
                paint = keep_paint(A)
                base, cont = carry_paint(A, body, paint)
            else:
                paint = cont = np.zeros(body.shape, bool); base = A.copy()
            stays = cv2.dilate(parts["stays"].astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
            take = body & ~paint & ~cont & ~stays
            R = red[y0:y1, x0:x1].astype(np.int16)
            # a tree the redraw drew is never taken (the flat input kept the out-of-box half of a tree, so the redraw
            # slices it at the box's edge): those px are filled from around them instead
            rg = ((R[..., 1] > R[..., 0] + 12) & (R[..., 1] > R[..., 2] + 4)).astype(np.uint8)
            hole = cv2.dilate(rg, np.ones((9, 9), np.uint8)).astype(bool) & take
            base[take & ~hole] = red[y0:y1, x0:x1][take & ~hole]    # the feather only reaches outward, never back to the canopy
            w = (cv2.GaussianBlur((take & ~hole).astype(np.float32), (0, 0), 2) * ~hole)[..., None]
            win = np.clip(red[y0:y1, x0:x1] * w + base * (1 - w), 0, 255).astype(np.uint8)
            if hole.any(): win = fill_columns(win, hole)
            res[y0:y1, x0:x1] = win
            print("box", bx, "tree px", n, "paint carried through", int(cont.sum()), "taken from the redraw", int((w[..., 0] > 0.5).sum()))
        Image.fromarray(res).save(out)
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
