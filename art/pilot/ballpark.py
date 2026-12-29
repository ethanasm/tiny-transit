"""Oracle Park. Field, stands and concourses measured on the NOAA ground grid."""

from functools import lru_cache

import cv2
import numpy as np
from scipy.interpolate import PchipInterpolator

from plazas import PLAZA
from salesforce import S, box, line, oval
from surfaces import grade

X, Y = 0, 18820
CHALK = (255, 249, 221)
CLAY = (196, 121, 81)
RIM = (55, 71, 78)


@lru_cache
def stadium(*, ground_only=False):
    # All local y coordinates start at map y=19040. Leave room above the
    # bowl for the upper deck and light banks.
    img = np.zeros((1250 * S, 1240 * S, 3), "uint8")
    depth = np.zeros(img.shape[:2], "f")
    offset = np.array([0, 19040 - Y])

    def fill(points, color, z=0):
        pts = np.rint((np.asarray(points) + offset) * S).astype("i")
        cv2.fillPoly(img, [pts], color)
        cv2.fillPoly(depth, [pts], float(z))

    def stroke(points, color, width=1, close=False):
        line(img, np.asarray(points) + offset, color, width, close)

    def ellipse(x, y, a, b, color):
        oval(img, x, y + offset[1], a, b, color)

    # Backstop, foul territory, right-field arcade and the angled wall at
    # Triples Alley. The coverage ends just west of the right-field corner.
    fence = np.array(
        [
            (136, 610),
            (281, 360),
            (420, 302),
            (791, 268),
            (850, 268),
            (892, 308),
            (892, 420),
            (864, 612),
            (831, 779),
            (451, 781),
        ]
    )
    fill(fence, CLAY)
    turf = np.array(
        [
            (166, 604),
            (298, 381),
            (427, 323),
            (792, 289),
            (839, 289),
            (871, 320),
            (872, 418),
            (845, 608),
            (814, 761),
            (461, 762),
        ]
    )
    fill(turf, (126, 174, 84))
    # Foreshorten the mowing diamonds to match the map's oblique ground plane.
    row, col = np.nonzero(img[:, :, 1] == 174)
    u, v = col / S, (row / S - offset[1]) / 0.707
    light = ((u + v) // 52 % 2 + (u - v) // 52 % 2).astype("uint8")
    img[row, col] = np.array([[105, 157, 75], [121, 171, 82], [137, 182, 91]])[light]
    stroke(fence, (45, 91, 78), 8, True)
    stroke(fence, (246, 188, 80), 2, True)

    # Home, first, second and third in projected order. Ninety feet between bases.
    home = np.array([798, 331])
    first = np.array([-167, 7])
    third = np.array([10, 118])
    bases = np.array([home, home + first, home + first + third, home + third])
    mound = home + (first + third) * 0.476
    theta = np.linspace(-0.44, 2.03, 105)
    arc = mound + 1.03 * (
        np.outer(np.cos(theta), first) + np.outer(np.sin(theta), third)
    )
    fill([home, *arc], CLAY)
    fill(home + 0.09 * (first + third) + 0.82 * (bases - home), (122, 170, 80))
    for pt in bases:
        ellipse(*pt, 18, 13, CLAY)
    ellipse(*mound, 18, 12, CLAY)
    ellipse(*mound, 12, 8, (212, 140, 92))
    stroke([mound - [3, 0], mound + [3, 0]], CHALK, 2)
    for axis, dist in [(first, 2.92), (third, 3.76)]:
        stroke([home, home + axis * dist], CHALK, 2)
    for pt in bases:
        fill(pt + np.array([[-4, 0], [0, 3], [4, 0], [0, -3]]), CHALK)
    for x in [785, 803]:
        stroke([(x, 325), (x + 9, 325), (x + 9, 337), (x, 337)], CHALK, 1, True)

    # Nested rows share the same breakpoints, so aisles line up as the
    # seating turns behind home. Height increases from the turf to the rim.
    rng = np.random.default_rng(24)

    def stands(inner, outer, h, n):
        t = np.arange(len(inner))
        samples = np.linspace(0, t[-1], 240)
        a, b = [PchipInterpolator(t, path)(samples) for path in (inner, outer)]

        def row(r):
            return a * (1 - r) + b * r

        for k in range(n):
            lo, hi = k / n, (k + 1) / n
            color = (65, 104, 103) if k % 11 else (190, 177, 154)
            fill(np.vstack((row(lo), row(hi)[::-1])), color, h * hi)
            stroke(row(lo), (35, 61, 67), 1.7)
            stroke(row(lo + 0.4 / n), (135, 158, 147), 0.9)
            # Stagger small seat backs between the aisle rails.
            for seat in row(lo + 0.5 / n)[k % 2 :: 2]:
                col = [
                    (48, 88, 85),
                    (108, 151, 138),
                    (93, 135, 130),
                    (170, 156, 122),
                    (198, 97, 53),
                ][rng.choice(5, p=[0.32, 0.29, 0.29, 0.05, 0.05])]
                ellipse(*seat, 1.6, 1.3, col)
            if k in (n // 2, n - 1):
                stroke(row(hi), RIM, 9)
                stroke(row(hi), (224, 203, 172), 6)
                stroke(row(hi) - [0, 2], CHALK, 1)
        for i in np.linspace(0, len(samples) - 1, len(inner) * 2 - 1, dtype=int):
            stroke([a[i], b[i]], RIM, 6)
            stroke([a[i], b[i]], (202, 191, 170), 3.5)

    stands(
        [
            (281, 360),
            (420, 302),
            (640, 282),
            (791, 268),
            (850, 268),
            (892, 308),
            (892, 420),
            (864, 612),
            (831, 779),
        ],
        [
            (327, 23),
            (466, 1),
            (654, -18),
            (814, -35),
            (976, -8),
            (1095, 72),
            (1154, 235),
            (1147, 471),
            (1069, 733),
        ],
        32,
        42,
    )
    stands(
        [(451, 781), (570, 780), (709, 779), (831, 779)],
        [(438, 868), (569, 869), (715, 867), (842, 864)],
        8,
        13,
    )
    stands(
        [(136, 610), (268, 683), (451, 781)],
        [(111, 706), (240, 783), (438, 868)],
        10,
        12,
    )
    fill([(831, 779), (1069, 733), (1010, 802), (848, 851)], (188, 173, 150), 9)
    # North-up renders add vertical objects after projecting the bowl.
    if ground_only:
        return img, depth
    for x, y in [(310, 359), (835, 780)]:
        stroke([(x, y), (x, y - 92)], RIM, 4)
        stroke([(x, y), (x, y - 92)], (255, 203, 65), 2)
    # Scoreboard and light banks.
    for x in [480, 619]:
        stroke([(x, 849), (x, 768)], RIM, 7)
    box(img, 454, 949, 194, 87, RIM, 4)
    box(img, 460, 955, 182, 75, (46, 85, 94))
    for k in range(8):
        box(img, 470 + 21 * k, 1008, 12, 7, (237, 197, 120))
    stroke([(495, 773), (547, 744), (600, 773), (547, 782)], (155, 200, 135), 4, True)
    depth[949 * S : 1036 * S, 454 * S : 648 * S] = 23
    for x, y in [(405, 19), (733, -12), (1138, 173), (1147, 549), (929, 804)]:
        stroke([(x, y), (x, y - 74)], RIM, 7)
        stroke([(x - 1, y), (x - 1, y - 74)], (181, 193, 187), 3)
        box(img, x - 41, y + 134, 82, 24, RIM, 2)
        for i in range(-4, 5):
            for j in (141, 151):
                oval(img, x + i * 8, y + j, 3, 3, CHALK)
    return img, depth


def landmark(view):
    if view.x >= 1240 or view.y >= Y + 1250 or view.y + view.h / S <= Y:
        return
    img, z = stadium()
    # The survey treats the stepped seating as closed buildings. Replace
    # those surfaces only inside the drawn bowl, keeping the exterior walls.
    i, j = (X - view.x) * S, (Y - view.y) * S
    a, b = max(0, i), max(0, j)
    r, d = min(view.w, i + img.shape[1]), min(view.h, j + img.shape[0])
    if a >= r or b >= d:
        return
    dst = np.s_[b:d, a:r]
    src = np.s_[b - j : d - j, a - i : r - i]
    use = img[src][:, :, 1] > 0
    view.height[dst][use] = z[src][use]
    view.image[dst][use] = grade(img[src][use])
    view.kind[dst][use] = PLAZA
