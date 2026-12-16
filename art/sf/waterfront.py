"""Ferry Plaza paving, vendor stalls, palms and F-line shelters.

Local coordinates follow the same axis as the Ferry Building arcade.
Tree rows and stop islands follow the survey. Furniture and market stalls
are illustrative details positioned in the remaining pedestrian space.
"""

from math import cos, pi, sin

import cv2 as cv
import numpy as np
from downtown import AA, CREAM, FERRY, INK, disc, ints, line, poly

A, B, C, D = FERRY
FRONT = (A + B) / 2
U = (A - B) / 1270
V = (D - A + C - B) / 422
BASIS = np.linalg.inv(np.column_stack([U, V]))
SUN = (255, 247, 222)
SHADE = (157, 144, 125)
PATIO = (226, 202, 168)
TEAL = (53, 110, 111)


def is_plaza_tree(x, y):
    if x < 67500 or x > 69000 or y < 21200 or y > 22600:
        return False
    dx, dy = x - FRONT[0], y - FRONT[1]
    u = BASIS[0, 0] * dx + BASIS[0, 1] * dy
    v = BASIS[1, 0] * dx + BASIS[1, 1] * dy
    return abs(u) < 680 and -253 < v < 0


def palm(img, foot, key):
    """Asymmetric pinnate fronds with a shaded underside and pale rachis."""
    crown = foot - [0, 54 + key % 13]
    for w, c, dx in [(9, INK, 0), (6, (124, 93, 64), 0), (2, (216, 175, 114), -2)]:
        line(img, [foot + [dx, 0], crown + [dx, 0]], c, w)
    for z in range(6, 48, 5):
        line(img, [foot - [2, z], foot + [2, -z + 1]], (92, 76, 56), 1)
    angles = np.arange(16) * pi / 8 + key * 0.7
    for i, t in enumerate(angles):
        reach = 23 + ((i * 3 + key) % 7) if i < 8 else 18 + ((i + key) % 7)
        aim = np.array([cos(t), 0.74 * sin(t)])
        side = np.array([-sin(t), 0.74 * cos(t)])
        bend = crown + aim * reach * 0.53 - [0, 10 if i < 8 else 16]
        end = crown + aim * reach - [0, 3 if i < 8 else 11]
        tint = (44, 104, 73) if i < 8 else (76, 133, 77)
        poly(img, [crown, bend - side * 4, end, bend + side * 4], tint, None)
        for f in (0.18, 0.33, 0.48, 0.63, 0.78):
            center = crown * (1 - f) ** 2 + 2 * f * (1 - f) * bend + f * f * end
            for sign in (-1, 1):
                q = center + aim * 4 + side * sign * (6 - 3 * f) + [0, 3]
                line(img, [center, q], (30, 78, 57) if sign < 0 else tint, 2)
        line(
            img,
            [crown, (crown + 2 * bend + end) * 0.25, end],
            (115, 159, 76) if i < 8 else (167, 193, 93),
            1,
        )
    disc(img, crown, 3, (101, 144, 69))


def umbrella(img, p, tint):
    # Small cafe table surrounded by an octagonal striped parasol.
    for s in (-1, 1):
        for t in (-1, 1):
            disc(img, p + [s * 10, t * 6], 4, TEAL)
            disc(img, p + [s * 10, t * 6 - 1], 3, CREAM)
    disc(img, p, 7, INK)
    disc(img, p - [0, 2], 6, CREAM)
    line(img, [p, p - [0, 16]], INK, 2)
    peak = p - [0, 23]
    rim = p + [[15 * cos(t), 11 * sin(t) - 15] for t in np.arange(8) * pi / 4]
    for i in range(8):
        poly(img, [peak, rim[i - 1], rim[i]], tint if i % 2 else SUN, None)
    line(img, rim, INK, 1, True)
    disc(img, peak, 2, CREAM)


def stall(img, p, color):
    corners = p + np.array(
        [-22 * U - 15 * V, 22 * U - 15 * V, 22 * U + 15 * V, -22 * U + 15 * V]
    )
    for point in corners:
        line(img, [point, point - [0, 16]], INK, 2)
    line(img, corners[:2] - [0, 5], (135, 84, 55), 6)
    for i, col in enumerate(
        [(139, 168, 65), (213, 83, 40), (236, 163, 53), (108, 153, 75)]
    ):
        line(
            img,
            [p - 15 * V + [0, -9] + U * s for s in (i * 10 - 20, i * 10 - 13)],
            col,
            4,
        )
    rim = corners - [0, 16]
    for i, col in enumerate([color, SUN, (205, 206, 185), color]):
        poly(img, [p - [0, 26], rim[i - 1], rim[i]], col, None)
    line(img, rim, INK, 1, True)
    line(img, [rim[0], p - [0, 26], rim[2]], CREAM, 1)


def waterfront(block):
    x, y = block.x, block.y
    img = block.image
    if x > 69000 or y > 22600 or x + img.shape[1] < 67500 or y + img.shape[0] < 21100:
        return
    origin = FRONT - [x, y]

    def pt(u, v, z=0):
        return origin + u * U + v * V - [0, z]

    def slab(l, r, f, b, h=0):
        return [pt(l, f, h), pt(r, f, h), pt(r, b, h), pt(l, b, h)]

    # Travertine bays, brick inlays and granite bands under the campanile.
    poly(img, slab(-671, 671, -102, 0), PATIO, None)
    for u in range(-670, 670, 10):
        line(img, [pt(u, -101), pt(u, 0)], (213, 188, 155))
    for v in range(-94, 0, 7):
        line(img, [pt(-670, v), pt(670, v)], (217, 191, 157))
    for u in range(-600, 601, 100):
        line(img, [pt(u, -100), pt(u, 0)], (186, 142, 111), 4)
        line(img, [pt(u + 3, -100), pt(u + 3, 0)], CREAM, 2)
    for v in (-101, -73, -14):
        line(img, [pt(-670, v), pt(670, v)], (173, 131, 105), 4)
        line(img, [pt(-670, v + 2), pt(670, v + 2)], CREAM, 2)
    for u in (-101, -65, 0, 65, 101):
        line(img, [pt(u, -101), pt(u, -62)], CREAM, 4)
    # Match the north arcade paving to the farmers market apron.
    for v in range(-60, 116, 35):
        line(img, [pt(-667, v), pt(-770, v)], (194, 160, 123), 3)
        line(img, [pt(-667, v + 2), pt(-770, v + 2)], SUN)
    for u in (-769, -735, -701, -667):
        line(img, [pt(u, -60), pt(u, 115)], (194, 160, 123), 2)
    # Two compact rows of market stalls, leaving the clock entrance clear.
    stalls = [pt(u, -37) for u in (-587, -535, -483, -431, 431, 483, 535, 587)] + [
        pt(-707, v) for v in (-39, 1, 41, 81)
    ]
    tables = [
        pt(u, v)
        for s in (-1, 1)
        for u, v in (
            (165 * s, -29),
            (187 * s, -56),
            (227 * s, -29),
            (315 * s, -52),
            (360 * s, -31),
        )
    ]
    palms = []
    for p, _ in block.records("trees"):
        xx, yy = p[0] + block.origin
        if is_plaza_tree(xx, yy):
            u, v = BASIS @ (p[0] - origin)
            if -187 < v < -160:
                # Clear both the platform and the tapering streetcar turnout.
                if -380 < u < -120 or u > 437:
                    continue
                v = -181
            if v < -215 and u > 478:
                continue
            palms.append((pt(u, v), int(xx + yy) % 53))
    shadows = np.zeros(img.shape[:2], np.uint8)
    for p, _ in palms:
        line(shadows, [p, p + [29, 16]], 65, 5)
        cv.ellipse(shadows, tuple(ints(p + [30, 16])), (19, 12), 20, 0, 360, 57, -1, AA)
    for p in stalls:
        poly(
            shadows,
            p
            + np.array(
                [-22 * U - 15 * V, 22 * U - 15 * V, 22 * U + 15 * V, -22 * U + 15 * V]
            )
            + [9, 6],
            62,
            None,
        )
    for p in tables:
        cv.ellipse(shadows, tuple(ints(p + [7, 4])), (15, 10), 20, 0, 360, 65, -1, AA)
    mask = cv.GaussianBlur(shadows, (7, 7), 1.8)
    cv.copyTo(
        cv.multiply(img, (0.77, 0.8, 0.83, 1)),
        cv.threshold(mask, 28, 255, cv.THRESH_BINARY)[1],
        img,
    )
    for i, p in enumerate(stalls):
        stall(
            img,
            p,
            [(237, 234, 207), (226, 139, 97), (125, 173, 165), (224, 186, 113)][i % 4],
        )
    for i, p in enumerate(tables):
        umbrella(img, p, [(189, 79, 60), TEAL, (217, 159, 69)][i % 3])
    # Slatted benches and cast-iron mooring bollards at the curb.
    for u in (-391, -260, -129, 129, 260, 391):
        for v in (-79, -76, -73):
            path = [pt(u - 13, v), pt(u + 13, v)]
            line(img, path, INK, 4)
            line(img, path, (194, 134, 82), 2)
    for u in range(-138, 139, 23):
        p = pt(u, -96)
        line(img, [p, p - [0, 7]], INK, 4)
        disc(img, p - [0, 7], 2, CREAM)
    # Transit islands occupy the two measured platform polygons in the median.
    for l, r, v in [(-294, -156, -181), (53, 195, -234)]:
        poly(img, slab(l, r, v - 6, v + 6), (200, 196, 181), INK)
        for u in range(l + 8, r, 9):
            line(img, [pt(u, v - 5), pt(u, v + 5)], (183, 176, 155))
        line(img, [pt(l, v - 4), pt(r, v - 4)], (246, 193, 79), 2)
        for u in (l + 23, r - 23):
            for s in (-1, 1):
                line(img, [pt(u + s * 16, v), pt(u + s * 16, v, 16)], INK, 3)
            poly(img, slab(u - 20, u + 20, v - 7, v + 7, 16), (103, 147, 148), INK)
            line(img, [pt(u - 20, v, 18), pt(u + 20, v, 18)], SUN, 2)
            for j in (-12, 0, 12):
                line(img, [pt(u + j, v - 7, 16), pt(u + j, v + 7, 16)], SUN)
    for p, key in sorted(palms, key=lambda pair: pair[0][1]):
        bed = p + np.array(
            [-10 * U - 6 * V, 10 * U - 6 * V, 10 * U + 6 * V, -10 * U + 6 * V]
        )
        poly(img, bed, (121, 153, 85), (114, 116, 88))
        line(img, bed[:2], CREAM, 2)
        palm(img, p, key)
