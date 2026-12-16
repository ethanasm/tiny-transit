"""South Beach Harbor and its promenade, from DataSF slips and the NOAA survey."""

from functools import lru_cache
from itertools import pairwise

import cv2
import numpy as np

from city import load_city
from plazas import PLAZA, visitors
from salesforce import S, box, line, oval, paste, tree

# Absolute x, y relative to the southern edge of the stadium.
Y = 19800
INK = (61, 77, 86)
CREAM = (255, 245, 217)


def fill(img, pts, color):
    cv2.fillPoly(img, [np.rint(np.asarray(pts) * S).astype("i")], color, cv2.LINE_AA)


def berths():
    """One long edge per finger pier. Adjacent fingers enclose two berths."""
    projection, _, _, land, *_ = load_city()
    for polygon in land:
        pts = projection.xy(polygon.exterior.coords) - [0, Y]
        a = pts[:-1]
        x, y = a.T
        dx, dy = np.diff(pts, axis=0).T
        fingers = (
            (x > 40)
            & (x < 1300)
            & (y > 470)
            & (y < 1950)
            & (dx > 30)
            & (dx < 70)
            & (abs(dy - 0.602 * dx) < 1)
        )
        edges = np.stack([a[fingers], pts[1:][fingers]], axis=1)
        for p, q in pairwise(edges):
            delta = q[0] - p[0]
            if abs(delta[1] + 0.83 * delta[0]) > 6 or not 25 < abs(delta[0]) < 54:
                continue
            for t in (0.25, 0.75):
                start, end = p + t * (q - p)
                if start[0] > 80:
                    yield start, end


def boat(img, start, end, rng):
    # A white sheer line, teak deck, tinted windscreen, furled sail and stays.
    bow = (end - start) * rng.uniform(0.72, 0.98)
    side = np.array([-1, 0.83]) * rng.uniform(5.7, 7.1)
    mid = (start + end) / 2
    if rng.random() < 0.5:
        bow = -bow

    def hull(points, color, drop=0):
        fill(img, [mid + bow * a + side * b + [0, drop] for a, b in points], color)

    rim = [
        (-0.51, -0.83),
        (-0.14, -1),
        (0.18, -0.84),
        (0.41, -0.49),
        (0.54, 0),
        (0.41, 0.49),
        (0.18, 0.84),
        (-0.14, 1),
        (-0.51, 0.83),
    ]
    hull(rim, (83, 132, 140), 4)
    hull(rim, INK, 1)
    hull(rim, (255, 251, 236), -1)
    hull(
        [
            (-0.43, -0.58),
            (-0.12, -0.65),
            (0.24, -0.5),
            (0.4, 0),
            (0.24, 0.5),
            (-0.12, 0.65),
            (-0.43, 0.58),
        ],
        (212, 193, 164),
        -1,
    )
    accent = [(47, 92, 124), (43, 127, 136), (190, 78, 53), (81, 108, 136)][
        rng.integers(4)
    ]
    hull(
        [(-0.28, -0.65), (0.12, -0.64), (0.26, 0), (0.12, 0.64), (-0.28, 0.65)],
        accent,
        -3,
    )
    hull(
        [(-0.21, -0.52), (0.07, -0.52), (0.12, 0), (0.07, 0.52), (-0.21, 0.52)],
        CREAM,
        -5,
    )
    if rng.random() < 0.42:
        foot = mid + bow * 0.07 - [0, 4]
        tip = foot - [0, rng.uniform(29, 47)]
        line(img, [mid - 0.43 * bow, tip, mid + 0.42 * bow], (91, 113, 122), 0.55)
        line(img, [foot, tip], INK, 2)
        line(img, [foot - [0.5, 0], tip - [0.5, 0]], CREAM, 1)


def parking(img, rng):
    # Two parking aisles meet the narrow Berry access in front of the clubhouse.
    lot = [
        (163, 263),
        (847, 263),
        (913, 307),
        (913, 544),
        (831, 559),
        (707, 501),
        (530, 488),
    ]
    asphalt = (113, 124, 135)
    fill(img, lot, asphalt)
    line(img, lot, CREAM, 5, True)
    box(img, 830, 114, 56, 180, CREAM, 5)
    box(img, 834, 115, 48, 181, asphalt)
    for y in range(141, 260, 23):
        line(img, [(858, y), (858, y + 13)], (238, 196, 95), 2)
    for x in range(836, 883, 6):
        line(img, [(x, 270), (x, 279)], CREAM, 3)
    for x, y in [(335, 313), (520, 313), (756, 313), (514, 405), (710, 405)]:
        line(img, [(x, y), (x + 19, y)], CREAM, 2)
        line(img, [(x + 13, y - 4), (x + 19, y), (x + 13, y + 4)], CREAM, 2)
    for x, y in [
        (569, 459),
        (611, 459),
        (653, 459),
        (752, 483),
        (788, 503),
        (832, 515),
        (882, 514),
    ]:
        oval(img, x, y + 9, 15, 10, CREAM)
        oval(img, x, y + 9, 13, 8, (142, 174, 91))
        tree(img, x, y, 11, rng)
    paint = [
        CREAM,
        (126, 180, 202),
        (196, 71, 57),
        (63, 86, 113),
        (237, 179, 65),
        (181, 194, 189),
    ]
    for y, first, last in [
        (280, 240, 814),
        (344, 355, 814),
        (371, 412, 814),
        (435, 502, 814),
    ]:
        box(img, first, y - 13, last - first, 26, (131, 141, 149))
        for x in range(first, last - 18, 19):
            line(img, [(x, y - 11), (x, y + 11)], CREAM, 1)
            if rng.random() < 0.27:
                continue
            c = paint[rng.integers(len(paint))]
            box(img, x + 4, y - 9, 14, 21, INK, 4)
            box(img, x + 3, y - 11, 13, 21, c, 3)
            box(img, x + 4, y - 8, 11, 14, (50, 78, 96), 3)
            box(img, x + 5, y - 5, 9, 8, c, 2)
            line(img, [(x + 6, y - 10), (x + 12, y - 10)], CREAM, 0.8)


@lru_cache
def waterfront():
    rng = np.random.default_rng(1889)
    img = np.zeros((1980 * S, 1590 * S, 3), "uint8")
    shore = np.array([(151, 451), (1428, 1220)])
    # Continuous timber rail, promenade, and the tree-lined planted strip.
    for inset, width, c in [
        (6, 7, INK),
        (9, 3, CREAM),
        (38, 39, (197, 165, 129)),
        (38, 34, (244, 213, 163)),
        (85, 49, (93, 134, 75)),
        (85, 43, (164, 193, 91)),
    ]:
        line(img, shore - [0, inset], c, width)
    for x in range(176, 1421, 22):
        y = 360 + x * 0.602
        oval(img, x, y - 7, 3.5, 3, INK)
        oval(img, x, y - 9, 2.7, 2, CREAM)
    for x in (306, 496, 701, 926, 1175):
        y = 360 + x * 0.602
        line(img, [(x, y), (x + 91, y - 75)], INK, 19)
        line(img, [(x, y), (x + 91, y - 75)], CREAM, 14)
    for x in range(187, 1379, 41):
        if min(abs(x - a) for a in (364, 554, 759, 984, 1233)) > 18:
            tree(img, x, 267 + x * 0.602, rng.uniform(13, 20), rng)
    parking(img, rng)
    # South Beach Park follows the bend in the Embarcadero.
    edge = [
        (1040, 303),
        (1249, 292),
        (1261, 481),
        (1281, 607),
        (1308, 716),
        (1373, 849),
        (1511, 1030),
        (1455, 1105),
        (1275, 999),
        (1141, 910),
        (1088, 778),
    ]
    fill(img, edge, (155, 190, 91))
    for x, y in rng.integers((1050, 320), (1480, 1040), size=(1200, 2)):
        if tuple(img[y * S, x * S]) == (155, 190, 91):
            line(img, [(x, y), (x + 2, y - 2)], (139, 175, 86))
    line(img, edge, (98, 141, 83), 5, True)
    paths = [
        [
            (923, 536),
            (1002, 592),
            (1110, 606),
            (1135, 674),
            (1213, 749),
            (1202, 861),
            (1343, 985),
            (1450, 1050),
        ],
        [(1110, 606), (1154, 472), (1215, 362), (1262, 333)],
        [(1211, 755), (1274, 771), (1380, 881), (1434, 934)],
    ]
    for col, width in [((113, 143, 90), 23), ((244, 218, 174), 17)]:
        for pts in paths:
            line(img, pts, col, width)
    for x, y in [
        (1100, 370),
        (1114, 417),
        (1105, 515),
        (1202, 533),
        (1232, 583),
        (1279, 691),
        (1259, 864),
        (1370, 931),
        (1421, 984),
    ]:
        oval(img, x + 10, y + 14, 20, 12, (105, 146, 78))
        line(img, [(x, y), (x, y + 16)], (101, 76, 58), 4)
        tree(img, x, y, 19, rng)
    visitors(img, lambda x, y: (x, 321 + x * 0.602 + y), rng, [(200, 0, 1140, 12, 43)])
    for a, b in sorted(berths(), key=lambda pair: pair[0][1]):
        if rng.random() < 0.79:
            boat(img, a, b, rng)
    return img


def landmark(view):
    if view.x >= 1590 or view.y >= Y + 1980 or view.y + view.h / S <= Y:
        return
    img = waterfront()
    paste(view, img, img[:, :, 1], 0, Y, 0, PLAZA)
