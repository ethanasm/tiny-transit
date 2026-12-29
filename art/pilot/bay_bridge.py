"""Western Bay Bridge in the common z0 projection.

The deck follows the two westbound DataSF freeway records from decks.py.
The anchorage and pier stations are read from the NOAA aerial survey.
Vertical dimensions are illustrative, relative to the flattened road plane.
"""

import itertools

import cv2
import numpy as np

from render import GROUND, ROOF, WALL
from surfaces import grade

# (station y, x) of the DataSF upper deck. Eastbound lanes run below it.
ALIGNMENT = ((21577.2, 4815.5), (23283.7, 5040.9), (30888.5, 5977.8))
ANCHOR, TOWER = 22180, 24580
INK = (51, 66, 81)
DARK = (77, 99, 115)
STEEL = (142, 164, 174)
LIGHT = (221, 233, 231)
CREAM = (255, 244, 211)


def axis(y):
    a, b = ALIGNMENT[:2] if y < ALIGNMENT[1][0] else ALIGNMENT[1:]
    return a[1] + (y - a[0]) * (b[1] - a[1]) / (b[0] - a[0])


def on_deck(x, y):
    # Keep ground-level foliage under the elevated road and its steelwork.
    return 21760 <= y <= 25212 and abs(x - axis(y)) < 104


def landmark(view):
    s = view.s
    if (
        view.x > 5640
        or view.x + view.w / s < 4640
        or view.y > 25220
        or view.y + view.h / s < 21750
    ):
        return
    art = np.zeros_like(view.image)
    role = np.zeros_like(view.kind)
    shade = np.zeros_like(role)

    # u across the deck and y along it in map pixels. h is the vertical
    # displacement in the image. The cross slope accounts for foreshortening.
    def pt(u, y, h=0):
        return (
            round((axis(y) + u - view.x) * s),
            round((y - 0.064 * u - h - view.y) * s),
        )

    def polygon(coords, color, kind=WALL):
        p = np.int32([pt(*q) for q in coords])
        cv2.fillPoly(art, [p], color)
        cv2.fillPoly(role, [p], kind)

    def line(a, b, color, width):
        p, q = pt(*a), pt(*b)
        thickness = max(1, round(width * s))
        cv2.line(art, p, q, color, thickness)
        cv2.line(role, p, q, WALL, thickness)

    def girder(a, b, width, face=STEEL):
        line(a, b, INK, width + 1.5)
        line(a, b, face, width)
        line(a, b, LIGHT, width * 0.25)

    def shadow(a, b, width, opacity=66):
        def cast(u, y, h):
            return pt(u + 0.54 * (h + 195), y + 0.32 * (h + 195))

        cv2.line(shade, cast(*a), cast(*b), opacity, round(width * s))

    # Long deck shadow, then lattice silhouettes on the bay.
    for y in range(21800, 25300, 100):
        shadow((0, y, 0), (0, y + 100, 0), 142, 52)
    for side in (-1, 1):
        shadow((side * 93, TOWER, -195), (side * 72, TOWER, 355), 24, 85)
    for h in range(0, 350, 70):
        for side in (-1, 1):
            shadow((side * 80, TOWER, h), (-side * 80, TOWER, h + 70), 8, 78)

    # Concrete caisson and the steel legs beneath the roadway. Cut the
    # projected roadway back out before drawing the above-deck truss.
    for station in (23115, TOWER):
        depth = 194 if station == TOWER else 122
        for h, width, color in [
            (-depth - 18, 124, DARK),
            (-depth - 7, 124, STEEL),
            (-depth, 117, LIGHT),
            (-depth + 6, 102, DARK),
        ]:
            polygon(
                [
                    (u, station + d, h)
                    for u, d in [
                        (-width, -42),
                        (width, -42),
                        (width, 25),
                        (width - 17, 42),
                        (17 - width, 42),
                        (-width, 25),
                    ]
                ],
                color,
                ROOF,
            )
        for side in (-1, 1):
            girder((side * 97, station, -depth), (side * 86, station, 0), 24)
            for h in range(0, depth - 50, 60):
                girder((side * 90, station, -h), (-side * 90, station, -h - 60), 7)
    # Leave the existing asphalt and lane markings at their actual coordinates.
    for a in range(21760, 25300, 96):
        b = a + 96
        p = np.int32([pt(u, y) for u, y in [(-56, a), (56, a), (56, b), (-56, b)]])
        cv2.fillPoly(role, [p], GROUND)
        cv2.fillPoly(shade, [p], 0)
        for side in (-1, 1):
            for u, width, color in [
                (64, 10, INK),
                (64, 7, STEEL),
                (60, 3, LIGHT),
                (54, 1.5, CREAM),
            ]:
                line((u * side, a), (u * side, b), color, width)
    shade = cv2.GaussianBlur(shade, (0, 0), 2 * s)
    cast = (shade > 0) & (view.kind == GROUND)
    view.image[cast] = view.image[cast] * (1 - shade[cast, None] / 255)
    for y in range(21760, 25320, 32):
        for side in (-1, 1):
            line((58 * side, y), (68 * side, y), DARK, 2)

    # Stepped concrete cable anchorages on Rincon Hill.
    for side in (-1, 1):
        for w, t, h, col in [
            (48, 128, 0, DARK),
            (46, 124, 14, STEEL),
            (42, 120, 18, LIGHT),
            (33, 98, 34, INK),
            (26, 86, 38, STEEL),
        ]:
            polygon(
                [
                    (side * (64 + u), ANCHOR + d, h)
                    for u, d in [(0, -t), (w, -t + 14), (w, t - 14), (0, t)]
                ],
                col,
                ROOF,
            )
        for y in range(22112, 22264, 24):
            line((side * 70, y, 39), (side * 85, y, 39), DARK, 4)

    # The west side span climbs to the saddles. The main span falls
    # toward its midpoint outside this crop, with paired vertical hangers.
    def rise(y):
        t = (y - ANCHOR) / (TOWER - ANCHOR)
        return (
            38 + 317 * t * t if y < TOWER else 42 + 313 * (1 - (y - TOWER) / 1510) ** 2
        )

    for side in (-1, 1):

        def cable(y, side=side):
            return (side * 69, y, rise(y))

        for y in range(ANCHOR + 48, 25440, 48):
            line((side * 68, y), cable(y), DARK, 2.5)
            line((side * 68, y), cable(y), LIGHT, 1)
        for width, color in [(8, INK), (6, STEEL), (2, LIGHT)]:
            for y in range(ANCHOR, 25440, 20):
                line(cable(y), cable(y + 20), color, width)
        for y in range(ANCHOR + 48, 25440, 48):
            u, v, z = cable(y)
            line((u - 4, v, z), (u + 4, v, z), DARK, 3)

    # Tapered, built-up columns with a shaded return, X frames,
    # riveted gussets, maintenance caps and red navigation lights.
    def post(side, h):
        return (side * (86 - 0.04 * h), TOWER, h)

    levels = [54, 130, 206, 282, 352]
    for a, b in itertools.pairwise(levels):
        for side in (-1, 1):
            girder(post(side, a), post(-side, b), 7)
        girder(post(-1, a), post(1, a), 10)
    girder(post(-1, 352), post(1, 352), 15)
    for side in (-1, 1):
        for offset, width, col in [
            (0, 27, INK),
            (0, 24, DARK),
            (-3, 18, STEEL),
            (-10, 3, LIGHT),
            (4, 3, LIGHT),
            (-4, 2, DARK),
        ]:
            line(
                (86 * side + offset, TOWER, 0),
                (71 * side + offset, TOWER, 373),
                col,
                width,
            )
        for h in levels + [373]:
            x, y, z = post(side, h)
            girder((x - 15, y, z), (x + 15, y, z), 6)
            for dx in (-11, 11):
                line((x + dx, y, z), (x + dx, y, z + 1), INK, 1.5)
        line((x, y, 375), (x, y, 388), INK, 3)
        line((x, y, 388), (x, y, 390), (232, 77, 46), 6)

    # In front of the low waterfront sheds, behind taller building surfaces.
    # Structural paint cuts out moving water. Do not flag the road under
    # suspended steel as a roof in the vehicle occlusion mask.
    take = (role != GROUND) & (view.height < 35)
    rows, cols = np.nonzero(take)
    y = rows / s + view.y
    centers = np.interp(y, *zip(*ALIGNMENT))
    outside = np.abs(cols / s + view.x - centers) > 70
    r, c = rows[outside], cols[outside]
    view.height[r, c] = np.maximum(view.height[r, c], 10)
    view.kind[take] = role[take]
    view.image[take] = grade(art[take])
