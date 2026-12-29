"""Landmarks on the high-resolution city grid. Colours are RGB.

Reproject the corridor's hand-drawn ground plans, keeping upright facades
vertical in the north-up view. All drawing coordinates are global until
the final clip so a tile boundary never changes the layout.
"""

import itertools
import json
import sys
from functools import lru_cache

import cv2 as cv
import numpy as np
from geometry import ROOT, project
from scipy.interpolate import CubicSpline

INK = (57, 73, 86)
CREAM = (253, 243, 215)
SLATE = (89, 106, 119)
GOLD = (238, 195, 100)
STEEL = (158, 177, 183)
AA = cv.LINE_AA
Z = 3.9
PILOT = ROOT / "art/pilot"
M = json.loads((ROOT / "web/public/lidar/manifest.json").read_text())
A = np.array(M["georef"]).reshape(2, 3)
GROUND = np.linalg.inv(A[:, :2])
ORIGIN = np.array([M["origin"]["lon"], M["origin"]["lat"]])
METRES = np.array([111320 * np.cos(np.deg2rad(ORIGIN[1])), 110540])


def city(coords):
    return project(coords) * 64


def survey(coords):
    metres = (np.array(coords) - A[:, 2]) @ GROUND.T
    return city(ORIGIN + metres / METRES)


def rectangle(x, y, w, h):
    return survey([(x, y), (x + w, y), (x + w, y + h), (x, y + h)])


def ints(a):
    return np.rint(a).astype("i")


# z0 dimensions from the pilot surveys. The original park chip was
# registered at roof level; restore the ground offset before projecting.
PARK = rectangle(8435, 20151, 320, 1898)
STATION = rectangle(1518, 16660, 482, 842)
FIELD = rectangle(0, 18820, 1240, 1250)
TOWER = survey([(8945, 21330)])[0]
FERRY = survey([(9770, 24062), (11040, 24194), (11040, 24405), (9770, 24273)])
SUTRO = city([(-122.45284, 37.75522)])[0]


def exclusions():
    return [
        ints(p)
        for p in [
            # Remove survey remnants of the old towers in the middle of the Bay.
            np.array(
                [
                    BAY[0] + (BAY[1] - BAY[0]) * t + np.array([s, s]) * 150
                    for t, s in [(0.06, -1), (0.97, -1), (0.97, 1), (0.06, 1)]
                ]
            ),
            PARK,
            STATION,
            FERRY,
            rectangle(8760, 21192, 360, 280),
            survey(
                [
                    (-130, 19664),
                    (270, 18940),
                    (1040, 18940),
                    (1300, 19288),
                    (1300, 19785),
                    (845, 20004),
                    (336, 20095),
                ]
            ),
        ]
    ]


def line(img, points, color, w=1, closed=False):
    cv.polylines(img, [ints(points)], closed, color, w, AA)


def poly(img, points, color, edge=INK):
    cv.fillPoly(img, [ints(points)], color, AA)
    if edge:
        line(img, points, edge, 2, True)


def disc(img, p, r, color):
    cv.circle(img, tuple(ints(p)), r, color, -1, AA)


def facade(img, a, b, height, n, stone, glass):
    # Glazed panels between pale piers on the two sun-facing sides.
    v = np.array([0, height])
    poly(img, [a, b, b - v, a - v], stone)
    for i in range(n):
        p = a + (b - a) * (i + 0.1) / n
        q = a + (b - a) * (i + 0.9) / n
        poly(img, [p - v * 0.12, q - v * 0.12, q - v * 0.84, p - v * 0.84], glass, None)
        line(img, [p - v * 0.52, q - v * 0.52], stone, 2)
        line(img, [p, p - v], CREAM, 2)
    line(img, [a - v * 0.93, b - v * 0.93], INK, 3)
    line(img, [a - v * 0.96, b - v * 0.96], CREAM, 4)


@lru_cache
def pilot():
    # Pilot scripts use bare imports. Its renderer shares a module name
    # with the low-zoom city renderer, so preserve the caller's binding.
    old = sys.modules.pop("render", None)
    sys.path.insert(0, str(PILOT))
    try:
        import ballpark
        import caltrain
        import salesforce
        import shaders

        return salesforce, ballpark, caltrain, shaders
    finally:
        sys.path.pop(0)
        if old is not None:
            sys.modules["render"] = old


@lru_cache(maxsize=4)
def texture(name):
    sf, ball, train, shaders = pilot()
    if name == "park":
        img, mask = sf.garden(shaders.tree)
        target = PARK - [0, Z * 24]
    elif name == "tower":
        img, mask, *_ = sf.tower(shaders.TOWER_TONES)
        target = TOWER + np.array(
            [[-184, -1344], [184, -1344], [184, 130], [-184, 130]]
        )
    elif name == "field":
        img, _ = ball.stadium(ground_only=True)
        mask = field_mask(ball, img)
        target = FIELD - [0, 86]
    else:
        img, _ = train.terminal()
        mask = np.ones(img.shape[:2], "uint8")
        target = STATION
    h, w = img.shape[:2]
    start = np.floor(target.min(axis=0)).astype("i")
    dims = tuple(np.ceil(target.max(axis=0) - start).astype("i"))
    source = np.float32([(0, 0), (w, 0), (w, h), (0, h)])
    matrix = cv.getPerspectiveTransform(source, np.float32(target - start))
    result = cv.warpPerspective(img, matrix, dims)
    alpha = cv.warpPerspective(np.uint8(mask > 0), matrix, dims, flags=cv.INTER_NEAREST)
    # Keep only the smaller north-up chips between blocks.
    for fn in (sf.garden, sf.tower, ball.stadium, train.terminal):
        fn.cache_clear()
    return start, result, alpha


def field_mask(ball, img):
    # The original lamps lean off the bowl in the corridor's projection.
    # Clip the stands to their surveyed outline; rebuild the masts vertically.
    from scipy.interpolate import PchipInterpolator

    rim = np.array(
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
        ]
    )
    curve = PchipInterpolator(np.arange(len(rim)), rim)(
        np.linspace(0, len(rim) - 1, 121)
    )
    lower = [
        (1010, 802),
        (848, 851),
        (842, 864),
        (715, 867),
        (569, 869),
        (438, 868),
        (240, 783),
        (111, 706),
        (136, 610),
        (281, 360),
    ]
    outline = np.vstack([curve, lower])
    mask = np.zeros(img.shape[:2], "uint8")
    cv.fillPoly(mask, [ints((outline + [0, 220]) * ball.S)], 1)
    return mask


def oracle(img, o):
    base, _, mask = texture("field")
    # Draw the brick exterior down to the Portwalk. Sample the outline in
    # equal columns, splitting at the corner of the right-field arcade.
    occupied = np.flatnonzero(mask.any(0))
    low = mask.shape[0] - np.argmax(mask[::-1], axis=0)
    left, right = occupied[0], occupied[-1]
    x = np.r_[np.arange(left, right, 22), right]
    edge = np.column_stack((x, low[x])) + base - o
    foot = edge + [0, 86]
    # Shadow of the upper deck on the promenade next to the cove.
    shade = np.zeros(img.shape[:2], "uint8")
    cast = np.vstack([foot, foot[::-1] + [34, 22]])
    cv.fillPoly(shade, [ints(cast)], 72, AA)
    img[:] = img * (1 - cv.GaussianBlur(shade, (13, 13), 3)[:, :, None] / 255)
    for i, (a, b) in enumerate(itertools.pairwise(foot)):
        if a[1] - b[1] > 36:
            continue
        brick = (168, 88, 65) if a[1] < b[1] else (136, 71, 55)
        poly(img, [a, b, b - [0, 92], a - [0, 92]], brick, None)
        for rise in [6, 41, 71, 79]:
            line(img, [a - [0, rise], b - [0, rise]], (110, 58, 48), 3)
        p = a * 0.86 + b * 0.14
        q = a * 0.14 + b * 0.86
        for z in (10, 49):
            arch = np.linspace(np.pi, 0, 12)
            v = (p + q) / 2 - [0, z + 15]
            curve = (
                v
                + np.outer(np.cos(arch), (q - p) * 0.5)
                - np.outer(np.sin(arch), [0, 7])
            )
            poly(img, [p - [0, z], *curve, q - [0, z]], (46, 64, 67), (100, 52, 42))
            line(img, curve, (225, 172, 125), 2)
            line(img, [v - [0, 6], v + [0, 14]], (105, 134, 129), 2)
            line(img, [p - [0, z + 14], q - [0, z + 14]], (105, 134, 129), 1)
        line(img, [a, a - [0, 81]], (224, 143, 105), 3)
        line(img, [a + [3, 0], a + [3, -81]], (114, 61, 46), 2)
    for z, w, color in [
        (0, 3, INK),
        (42, 3, (230, 180, 134)),
        (75, 4, INK),
        (77, 3, CREAM),
    ]:
        line(img, foot - [0, z], color, w)
    stamp(img, o, "field")
    # Retain the limestone cap along both edges, including the King St side.
    back = np.column_stack((x, np.argmax(mask[:, x], axis=0))) + base - o
    line(img, back, INK, 6)
    line(img, back, CREAM, 3)
    line(img, edge, INK, 5)
    line(img, edge, CREAM, 2)

    # Freestanding center-field scoreboard, looking back to home plate.
    def pt(u, v):
        return survey([(u, v + 19040)])[0] - o - [0, 86]

    for u, v in [(310, 359), (835, 780)]:
        p = pt(u, v)
        line(img, [p, p - [0, 98]], INK, 5)
        line(img, [p, p - [0, 98]], GOLD, 3)
    start, end = pt(447, 855), pt(648, 855)
    vec = end - start

    def screen(x, z):
        return start + vec * x - [0, z]

    for t in (0.15, 0.85):
        line(img, [screen(t, 0), screen(t, 55)], INK, 9)
        line(img, [screen(t, 0), screen(t, 55)], STEEL, 4)
    for lo, hi, z, h, col in [
        (0, 1, 32, 123, (38, 71, 69)),
        (0.04, 0.96, 39, 115, (28, 53, 67)),
    ]:
        poly(img, [screen(lo, z), screen(hi, z), screen(hi, h), screen(lo, h)], col)
    for i in range(10):
        for j in range(2):
            p = screen(0.09 + i * 0.09, 52 + j * 12)
            disc(img, p, 3, GOLD if (i + j) % 3 else CREAM)
    line(img, [screen(0.06, 75), screen(0.94, 75)], STEEL, 2)
    line(
        img,
        [screen(0.33, 94), screen(0.5, 108), screen(0.67, 94), screen(0.5, 81)],
        (140, 195, 139),
        3,
        True,
    )
    for t in (0.1, 0.5, 0.9):
        pole = screen(t, 123)
        line(img, [pole, pole - [0, 42]], INK, 2)
        poly(
            img,
            [pole - [0, 42], pole + [23, -35], pole - [0, 28]],
            (231, 103, 50),
            None,
        )

    for u, v in [(405, 19), (733, -12), (1138, 173), (1147, 549)]:
        pole = pt(u, v)
        x = int(pole[0] + o[0] - base[0])
        y = low[x] - 2 if u < 1000 else np.argmax(mask[:, x]) + 2
        pole[1] = base[1] + y - o[1]
        top = pole - [0, 112]
        for w, c in [(9, INK), (5, STEEL), (2, CREAM)]:
            line(img, [pole, top], c, w)
        for sign in (-1, 1):
            line(img, [pole - [0, 67], top + [30 * sign, 0]], INK, 3)
        poly(img, top + [[-41, -13], [41, -13], [41, 13], [-41, 13]], SLATE)
        for x in range(-35, 36, 7):
            for z in (-7, 0, 7):
                disc(img, top + [x, z], 2, CREAM)


def stamp(img, origin, name):
    base, chip, mask = texture(name)
    i, j = base - origin
    x0, y0 = max(i, 0), max(j, 0)
    x1 = min(img.shape[1], i + chip.shape[1])
    y1 = min(img.shape[0], j + chip.shape[0])
    if x0 < x1 and y0 < y1:
        s = np.s_[y0 - j : y1 - j, x0 - i : x1 - i]
        cv.copyTo(chip[s], mask[s], img[y0:y1, x0:x1])


# The two endpoints are inside the upper deck of I-80 and the terminal.
# Reuse the alignment of pilot/freeways.py and pilot/salesforce.py.
BUS = survey(
    [
        (5040, 20205),
        (5390, 20310),
        (5770, 20370),
        (6480, 20382),
        (6970, 20387),
        (7450, 20362),
        (7735, 20360),
        (7915, 20328),
        (8095, 20255),
        (8275, 20181),
        (8455, 20150),
        (8560, 20150),
    ]
)
BUS = CubicSpline(np.arange(len(BUS)), BUS)(np.linspace(0, 11, 221))
BUS[:, 1] -= np.clip(np.linspace(0, 3, len(BUS)), 0, 1) * Z * 14


def busway(img, o):
    path = BUS - o
    tangent = np.gradient(path, axis=0)
    side = np.column_stack((-tangent[:, 1], tangent[:, 0]))
    side /= np.linalg.norm(side, axis=1)[:, None]
    for pt in path[15:-4:15]:
        line(img, [pt, pt + [0, 63]], SLATE, 20)
        line(img, [pt, pt + [0, 63]], STEEL, 12)
    for color, width, dy in [
        (INK, 83, 19),
        (STEEL, 80, 16),
        (INK, 84, 0),
        (CREAM, 78, 0),
        (SLATE, 68, 0),
        (GOLD, 2, 0),
    ]:
        line(img, path + [0, dy], color, width)
    for sign in (-1, 1):
        line(img, path + side * sign * 30, CREAM, 2)
        edge = path + side * sign * 36
        top = edge[166] - [0, 151]
        for k in range(135, 201, 5):
            for color, w in ((INK, 4), (CREAM, 2)):
                line(img, [edge[k], top], color, w)
        for color, w in ((INK, 17), (STEEL, 13), (CREAM, 6)):
            line(img, [edge[166], top - [0, 12]], color, w)


@lru_cache(maxsize=1)
def ferry_chip():
    """Draw the Ferry Building in its own local axes at twice tile resolution.

    u follows the nave to the southeast. v runs from the Embarcadero to
    the Bay. Heights are screen pixels, independent of the ground grid.
    Supersample the fine mouldings once rather than clipping at tile seams.
    """
    base = ints(FERRY.min(axis=0)) - [120, 200]
    canvas = np.zeros((2440, 2420, 4), np.uint8)
    a, b, c, d = FERRY - base
    along = (a - b) / 1270
    across = (c - b + d - a) / 422
    center = (a + b) / 2
    outline = (61, 71, 78)
    sun = (255, 246, 221)
    stone = (239, 215, 179)
    sand = (212, 181, 151)
    dark = (163, 133, 116)
    recess = (85, 76, 74)
    deep = (42, 66, 81)
    glass = (71, 111, 129)
    shine = (146, 183, 189)
    patina = (70, 128, 126)

    def pts(points):
        u, v, h = np.array(points).T
        return ints(
            2
            * (
                center
                + np.outer(u, along)
                + np.outer(v, across)
                - np.column_stack((np.zeros_like(h), h))
            )
        )

    def shape(points, color, edge=None, w=1):
        p = pts(points)
        cv.fillPoly(canvas, [p], (*color, 255), AA)
        if edge:
            cv.polylines(canvas, [p], True, (*edge, 255), round(w * 2), AA)

    def stroke(points, color, w=1):
        cv.polylines(canvas, [pts(points)], False, (*color, 255), round(w * 2), AA)

    def block(l, r, f, b, h, k, light=stone, shadow=sand, top=sun):
        shape([(l, f, h), (r, f, h), (r, f, k), (l, f, k)], light, outline)
        shape([(r, f, h), (r, b, h), (r, b, k), (r, f, k)], shadow, outline)
        shape([(l, f, k), (r, f, k), (r, b, k), (l, b, k)], top, outline)

    def window(wall, x, w, low, high, radius, pier):
        # Fanlight set back under a double stone archivolt.
        def arch(s):
            return (
                [wall(x - w + s, low)]
                + [
                    wall(
                        x + (w - s) * np.cos(t),
                        high - radius + (radius - s) * np.sin(t),
                    )
                    for t in np.linspace(np.pi, 0, 15)
                ]
                + [wall(x + w - s, low)]
            )

        shape(arch(-2), pier, dark)
        shape(arch(0), recess, outline)
        shape(arch(2), deep)
        stroke(arch(2), glass)
        for pos in (-0.65, 0, 0.65):
            z = high - radius - 2
            u = x + pos * w
            shape(
                [
                    wall(u - 0.24 * w, low),
                    wall(u + 0.24 * w, low),
                    wall(u + 0.24 * w, z),
                    wall(u - 0.24 * w, z),
                ],
                glass,
            )
            stroke([wall(u - 0.2 * w, low + 4), wall(u - 0.2 * w, z - 1)], shine)
        for frac in (-0.35, 0.35):
            stroke([wall(x + frac * w, low), wall(x + frac * w, high - 4)], pier, 1.5)
        for h in (high - radius - 2, (high + low) * 0.5 - 3):
            stroke([wall(x - w, h), wall(x + w, h)], pier, 1.5)
        stroke([wall(x - w - 1, low), wall(x + w + 1, low)], sun, 2)

    def arcade(wall, first, last, count, low, high, pier):
        pitch = (last - first) / count
        for i in range(count):
            mid = first + (i + 0.5) * pitch
            window(wall, mid, pitch * 0.38, low, high, pitch * 0.32, pier)
            side = mid + pitch * 0.48
            stroke([wall(side, low - 4), wall(side, high + 3)], pier, 2)
            stroke([wall(side - 4, high - 13), wall(side + 4, high - 13)], pier, 3)
            stroke([wall(mid, high - 2), wall(mid, high + 2)], sun, 3)

    # Long low wings, rusticated plinth and cornice with a deep eave.
    block(-635, 635, 0, 211, 0, 69, stone, sand, (193, 120, 93))
    arcade(lambda u, h: (u, 0, h), -634, 634, 30, 8, 57, sun)
    arcade(lambda v, h: (635, v, h), 0, 211, 7, 8, 57, stone)
    for h, col, w in [
        (3, dark, 4),
        (6, sun, 2),
        (59, dark, 3),
        (61, stone, 2),
        (63, recess, 2),
        (67, sun, 5),
    ]:
        stroke([(-635, 0, h), (635, 0, h), (635, 211, h)], col, w)
    # Pitched terracotta tile, flashings, a continuous glazed clerestory.
    for side, ridge, base_col, ridge_col in [
        (210, 129, (180, 107, 88), (215, 141, 107)),
        (1, 81, (224, 153, 112), (249, 185, 135)),
    ]:
        shape(
            [(-635, side, 70), (635, side, 70), (635, ridge, 88), (-635, ridge, 88)],
            base_col,
            outline,
        )
        for u in range(-632, 635, 5):
            stroke([(u, side, 71), (u, ridge, 88)], ridge_col, 1.5)
        for u in range(-630, 635, 42):
            stroke([(u, side, 71), (u, ridge, 88)], (138, 89, 76), 1.5)
            stroke([(u + 2, side, 71), (u + 2, ridge, 88)], ridge_col)
        for t in np.arange(0.125, 1, 0.125):
            v = side + (ridge - side) * t
            stroke(
                [(-635, v, 70 + 18 * t), (635, v, 70 + 18 * t)], (199, 130, 101), 0.5
            )
    shape([(635, 0, 69), (635, 81, 88), (635, 129, 88), (635, 211, 69)], stone, outline)
    block(-634, 635, 81, 129, 86, 94, sand, dark)
    for side, color in [(129, glass), (81, shine)]:
        shape(
            [(-634, side, 94), (635, side, 94), (635, 105, 104), (-634, 105, 104)],
            color,
            outline,
        )
        for u in range(-632, 633, 16):
            stroke([(u, side, 94), (u, 105, 104)], sun, 2)
        mid = (side + 105) / 2
        stroke([(-633, mid, 99), (634, mid, 99)], stone, 1)
    stroke([(-635, 105, 104), (635, 105, 104)], sun, 3)
    # End pavilions stand proud of the arcades.
    for l, r in [(-642, -558), (558, 642)]:
        block(l, r, -6, 81, 0, 79)
        arcade(lambda u, h: (u, -6, h), l, r, 2, 7, 65, sun)
        arcade(lambda v, h, r=r: (r, v, h), -6, 81, 3, 7, 65, stone)
        block(l - 3, r + 3, -9, 84, 72, 78)
        block(l, r, -6, 81, 78, 84, sun, sand, (211, 145, 105))
        shape(
            [(l + 7, 1, 84), (r - 7, 1, 84), (r - 7, 74, 84), (l + 7, 74, 84)],
            sand,
            outline,
        )
    # Main portico and broad granite steps.
    for step in range(6):
        block(-110, 110, -64 + step * 6, -27, step * 2, step * 2 + 2, sand, dark, stone)
    block(-111, 111, -29, 84, 12, 92)
    arcade(lambda u, h: (u, -29, h), -111, 111, 5, 13, 76, sun)
    arcade(lambda v, h: (111, v, h), -29, 84, 4, 13, 76, stone)
    for u in (-110, -68, 68, 110):
        block(u - 4, u + 4, -32, -28, 11, 84, sun)
    block(-116, 116, -34, 88, 82, 88)
    block(-111, 111, -29, 84, 88, 93, sun, sand, (192, 167, 139))

    # Square campanile. Both dials, their hands and the arched belfry
    # are drawn in the local plane of the corresponding stone face.
    def clock(wall):
        def point(t, r):
            return wall(r * np.sin(t), 219 + r * np.cos(t) * 0.93)

        for r, col in [(40, dark), (38, outline), (36, GOLD), (33, deep), (30, sun)]:
            shape([point(t, r) for t in np.linspace(0, 2 * np.pi, 64)], col)
        for i, t in enumerate(np.arange(60) * np.pi / 30):
            stroke(
                [point(t, 22 if i % 5 == 0 else 26), point(t, 29)],
                deep,
                2.5 if i % 5 == 0 else 1,
            )
        stroke([point(-np.pi / 3, 17), wall(0, 219), point(np.pi / 3, 24)], deep, 3.5)
        shape([point(t, 3) for t in np.linspace(0, 2 * np.pi, 16)], GOLD, outline)

    block(-51, 51, -17, 52, 93, 275)
    for wall, pier in [
        (lambda u, h: (u, -17, h), sun),
        (lambda u, h: (51, 17.5 + u * 0.676, h), stone),
    ]:
        for i in (-45, 45):
            stroke([wall(i, 96), wall(i, 273)], dark, 6)
            stroke([wall(i - 1, 96), wall(i - 1, 273)], pier, 4)
        for x in (-29, -10, 10, 29):
            window(wall, x, 7.5, 106, 171, 8, pier)
        for z in (100, 177, 261, 269):
            stroke([wall(-51, z), wall(51, z)], dark, 3)
            stroke([wall(-51, z + 2), wall(51, z + 2)], pier, 3)
        clock(wall)
    block(-57, 57, -22, 57, 271, 278, sun, sand, patina)
    block(-36, 36, -6, 41, 278, 318)
    for wall, pier in [
        (lambda u, h: (u, -6, h), sun),
        (lambda u, h: (36, 17.5 + u * 0.65, h), stone),
    ]:
        for x in (-22, 0, 22):
            window(wall, x, 8, 281, 313, 9, pier)
    block(-40, 40, -10, 45, 316, 320, sun, sand, patina)
    peak = (0, 17.5, 380)
    shape([(-40, -10, 320), (40, -10, 320), peak], patina, outline, 2)
    shape([(40, -10, 320), (40, 45, 320), peak], deep, outline, 2)
    for u in (-32, -16, 0, 16, 32):
        stroke([(u, -10, 321), peak], shine)
    stroke([peak, (0, 17.5, 398)], outline, 2)
    cv.circle(canvas, tuple(pts([peak])[0]), 7, (*GOLD, 255), -1, AA)
    return base, cv.resize(canvas, None, fx=0.5, fy=0.5, interpolation=cv.INTER_AREA)


def ferry(img, o):
    base, chip = ferry_chip()
    i, j = base - o
    x0, y0 = max(i, 0), max(j, 0)
    x1, y1 = min(img.shape[1], i + chip.shape[1]), min(img.shape[0], j + chip.shape[0])
    if x0 >= x1 or y0 >= y1:
        return
    region = img[y0:y1, x0:x1]
    plate = chip[y0 - j : y1 - j, x0 - i : x1 - i]
    # Use the silhouette for a soft cast shadow on the surrounding apron.
    shadow = cv.GaussianBlur(chip[:, :, 3], (23, 23), 6)
    shadow = np.roll(shadow, (27, 46), axis=(0, 1))[y0 - j : y1 - j, x0 - i : x1 - i]
    region[:] = region * (1 - shadow[:, :, None] / 850)
    region[:] = np.minimum(255, plate[:, :, :3] + region * (1 - plate[:, :, 3:] / 255))


def sutro(img, o):
    """The tripod, two truss platforms and three red and white antenna stacks."""
    base = SUTRO - o
    red = (195, 65, 45)

    def legs(h):
        width = np.interp(h, [0, 148, 215, 245], [201, 78, 123, 142])
        return base + [[-width, -Z * h], [0, -Z * h - 106], [width, -Z * h]]

    for i in (1, 0, 2):
        for a, b in zip(range(0, 240, 10), range(10, 250, 10)):
            color = red if (a // 30) % 2 == 0 else CREAM
            p, q = legs(a)[i], legs(b)[i]
            for dx in (-13, 13):
                line(img, [p + [dx, 0], q + [dx, 0]], INK, 8)
                line(img, [p + [dx, 0], q + [dx, 0]], color, 5)
                line(img, [p + [dx, 0], q - [dx, 0]], color, 4)
            line(img, [q - [14, 0], q + [14, 0]], INK, 3)
        peak = legs(240)[i]
        for j in range(7):
            p = peak - [0, j * 38]
            line(img, [p, p - [0, 38]], INK, 18 - j * 2)
            line(img, [p, p - [0, 38]], red if j % 2 == 0 else CREAM, 14 - j * 2)
        disc(img, peak - [0, 266], 5, red)
    for level in (110, 205, 238):
        for h in (level - 6, level):
            pts = legs(h)
            line(img, pts, INK, 13, True)
            line(img, pts, CREAM if h == level else red, 9, True)
            for p, q in zip(pts, np.roll(pts, 1, axis=0)):
                zig = np.linspace(p, q, 19)
                zig[1::2, 1] += 22
                line(img, zig, red, 3)


# Meet the surveyed motorway approaches on each shore. The suspended
# roadway has a level grade; only the approaches follow terrain.
GATE = city([(-122.47756, 37.81129), (-122.47980, 37.83034)])
BAY = city([(-122.38813, 37.78856), (-122.36746, 37.80785)])
EAST = city([(-122.35835, 37.81535), (-122.337, 37.82087)])


def bridge(img, o, axis, spans, golden=False, eastern=False):
    """Steel suspension bridges and the single-mast eastern span/skyway."""
    a, b = axis - o
    d = b - a
    length = np.linalg.norm(d)
    side = np.array([-d[1], d[0]]) / length
    if side[1] < 0:
        side = -side
    shade = (130, 49, 32) if golden else (74, 91, 105)
    paint = (207, 72, 43) if golden else (161, 179, 189)
    accent = (255, 146, 98) if golden else (245, 246, 236)
    height = 630 if golden else 440
    width = 80 if golden else 146 if eastern else 70
    u = side * width
    row = np.array([0, 1])

    # Use the whole projected axis when interpolating piers and joints so a
    # narrow tile never changes the phase. Skip detail outside the tile.
    def visible(p, pad=280):
        return (
            -pad < p[0] < img.shape[1] + pad
            and -pad < p[1] < img.shape[0] + pad + height
        )

    # Piers with pale granite footings. The concrete skyway beyond the
    # self-anchored span carries traffic on two parallel viaducts.
    for f in spans[1:-1] + (list(np.arange(spans[-1], 1, 0.071)) if eastern else []):
        base = a + d * f
        if not visible(base):
            continue
        h = 100 if not eastern else 130
        for z, w, c in [
            (h, 74, INK),
            (h - 3, 68, STEEL),
            (h - 20, 58, shade),
            (h - 25, 56, CREAM),
        ]:
            line(img, [base - u + row * z, base + u + row * z], c, w)
        for s in (-1, 1):
            foot = base + s * u * 0.78
            for w, c, dx in [
                (52, INK, 0),
                (48, shade, 0),
                (35, STEEL, -5),
                (6, CREAM, -17),
            ]:
                line(img, [foot + [dx, 0], foot + [dx, h - 24]], c, w)
    # Rectangular abutments, trussed lower deck, raised walkways.
    for w, c, h in [
        (width + 9, INK, 31),
        (width + 6, shade, 28),
        (width + 7, INK, 0),
        (width + 4, paint, 0),
        (width - 2, CREAM, 0),
        (width - 7, (99, 112, 125), 0),
    ]:
        e = side * w
        poly(img, np.array([a - e, b - e, b + e, a + e]) + row * h, c, None)
    if not golden:
        diag = np.linspace(a + u, b + u, 1 + int(length / 27))
        diag[1::2, 1] += 26
        if not eastern:
            line(img, diag, STEEL, 3)
        for z, col in [(27, INK), (24, STEEL), (5, shade)]:
            line(img, [a + u + row * z, b + u + row * z], col, 3)

    # Five lanes on the west deck, six on the Golden Gate and two
    # five-lane decks on the eastern span, separated by a median.
    lanes = 6 if golden else 10 if eastern else 5
    for i in range(1, lanes):
        off = u * (2 * i / lanes - 1)
        if i * 2 == lanes:
            for w, col in (
                [(15, INK), (11, STEEL), (4, CREAM)]
                if eastern
                else [(6, INK), (4, GOLD)]
            ):
                line(img, [a + off, b + off], col, w)
        else:
            for s in np.arange(0, 1, 56 / length):
                start = a + d * s + off
                if visible(start, 80):
                    line(img, [start, a + d * min(1, s + 22 / length) + off], CREAM, 2)
    for sign in (-1, 1):
        e = sign * u
        for z, w, col in [(0, 10, INK), (-2, 8, paint), (-5, 3, accent)]:
            line(img, [a + e + [0, z], b + e + [0, z]], col, w)

    for f in spans[1:-1]:
        base = a + d * f
        if not visible(base):
            continue
        if f == 0.5 and not golden:
            # The middle anchorage receives both pairs of main cables.
            for s in (-1, 1):
                p = base + u * s
                poly(img, p + [[-42, 0], [42, 0], [32, -130], [-32, -130]], shade)
                poly(img, p + [[-42, 0], [13, 0], [11, -130], [-32, -130]], STEEL)
                line(img, [p + [-30, -126], p + [30, -126]], accent, 6)
            continue
        if eastern:
            for s in (-1, 1):
                p = base + side * s * 24
                q = base + side * s * 10 - [0, height + 27]
                for w, col in [(24, shade), (19, STEEL), (11, accent)]:
                    line(img, [p, q], col, w)
            for z in np.arange(55, height, 48):
                p = base - row * z
                line(img, [p - side * 14, p + side * 14], STEEL, 7)
            continue

        # Art Deco stepped ribs for the Gate, open cross braces for the Bay.
        for s in (-1, 1):
            foot = base + s * u
            for i in range(4):
                w = 24 - i * 2
                lo = foot - row * ((height + 32) * i / 4)
                hi = foot - row * ((height + 32) * (i + 1) / 4)
                poly(img, [lo - [w, 0], lo + [w, 0], hi + [w, 0], hi - [w, 0]], shade)
                poly(
                    img,
                    [
                        lo - [w - 2, 0],
                        lo + [w // 2, 0],
                        hi + [w // 2, 0],
                        hi - [w - 2, 0],
                    ],
                    paint,
                    None,
                )
                for x, col in [(-w + 5, accent), (w // 2 - 3, shade), (-w + 10, shade)]:
                    line(img, [lo + [x, 0], hi + [x, 0]], col, 2)
                line(img, [lo - [w, 0], lo + [w, 0]], accent, 2)
            top = foot - [0, height + 32]
            line(img, [top - [17, 0], top + [17, 0]], INK, 6)
            line(img, [top - [16, 0], top + [16, 0]], accent, 3)
            disc(img, top - [0, 6], 5, (251, 93, 61))
        levels = np.linspace(95, height, 5 if golden else 6)
        for i, h in enumerate(levels):
            p = base - [0, h]
            thick = 26 if golden else 14
            if not golden and i > 0:
                for s in (-1, 1):
                    q = base + s * u - [0, levels[i - 1]]
                    for w, col in [(11, INK), (8, paint), (3, accent)]:
                        line(img, [p - s * u, q], col, w)
            for c, w in [(INK, thick + 4), (shade, thick), (paint, thick - 6)]:
                line(img, [p - u, p + u], c, w)
            line(img, [p - u - [0, thick * 0.36], p + u - [0, thick * 0.36]], accent, 3)
            if golden:
                for t in np.linspace(-0.69, 0.69, 8):
                    line(img, [p + u * t - [0, 9], p + u * t + [0, 9]], shade, 2)

    for sign in (-1, 1):
        for lo, hi in itertools.pairwise(spans):

            def high(f):
                return (
                    7
                    if f in (spans[0], spans[-1])
                    else 130
                    if f == 0.5 and not golden
                    else height
                )

            t = np.linspace(0, 1, max(16, round((hi - lo) * length / 44)))
            road = a + u * sign + np.outer(lo + t * (hi - lo), d)
            h = high(lo) * (1 - t) ** 2 + high(hi) * t**2
            if min(high(lo), high(hi)) == height:
                h -= t * (1 - t) * (2 * height - 136)
            cable = road - np.outer(h, [0, 1])
            if eastern:
                cable -= np.outer(h / height, sign * u)
            for p, q in zip(road[1:-1], cable[1:-1]):
                if visible(p):
                    line(img, [p, q], shade, 3)
                    line(img, [p, q], paint, 1)
                    disc(img, q, 5, shade)
            for color, w in [(INK, 13), (paint, 10)]:
                line(img, cable, color, w)
            line(img, cable - [0, 3], accent, 2)


def draw(image, x, y):
    o = np.array([x, y])
    bottom = y + image.shape[0]
    right = x + image.shape[1]

    def near(p, margin=10, rise=0):
        return (
            x - margin <= p[:, 0].max()
            and right + margin >= p[:, 0].min()
            and y - margin <= p[:, 1].max()
            and bottom + margin + rise >= p[:, 1].min()
        )

    if near(STATION):
        stamp(image, o, "station")
    if near(FIELD, 100, 240):
        oracle(image, o)
    if near(FERRY, 90, 400):
        ferry(image, o)
    if near(BUS, 110, 210):
        busway(image, o)
    if near(PARK, 10, 100):
        a, b, _, d = PARK - o
        for p, q, n in [(a, b, 14), (d, a, 98)]:
            facade(image, p, q, Z * 24, n, (182, 197, 201), SLATE)
        stamp(image, o, "park")
    if near(TOWER[None], 190, 1350):
        stamp(image, o, "tower")
    if near(SUTRO[None], 230, 1350):
        sutro(image, o)
    if near(GATE, 240, 780):
        bridge(image, o, GATE, [0.018, 0.157, 0.759, 0.925], golden=True)
    if near(BAY, 240, 580):
        bridge(image, o, BAY, [0, 0.114, 0.372, 0.5, 0.628, 0.886, 1])
    if near(EAST, 240, 580):
        bridge(image, o, EAST, [0.095, 0.21, 0.414], eastern=True)
