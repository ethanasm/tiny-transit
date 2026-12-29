"""Illustrated Fourth and King terminal on the survey grid."""

from functools import lru_cache

import numpy as np

from plazas import PLAZA
from salesforce import S, box, line, oval
from surfaces import grade

X, Y = 1518, 16660
W, H = 482, 842
STEEL = (68, 78, 87)
CREAM = (255, 247, 222)
RED = (192, 60, 49)
GLASS = (87, 137, 149)


def consist(img, x, end):
    """Parked commuter cars and their roof gear, part of the illustration."""
    for i in range(3):
        y = end - 130 * (i + 1)
        box(img, x - 7, y + 4, 21, 129, STEEL, 4)
        box(img, x - 10, y, 20, 128, RED, 4)
        box(img, x - 8, y, 16, 125, (234, 238, 233), 3)
        for v in (y + 11, y + 88):
            box(img, x - 6, v, 12, 26, (142, 156, 161), 2)
            for j in (6, 18):
                oval(img, x, v + j, 4, 4, STEEL)
                oval(img, x, v + j, 2, 2, (175, 185, 187))
        for k in (-4, 0, 4):
            line(img, [(x + k, y + 40), (x + k, y + 84)], (180, 186, 190))
    box(img, x - 8, end - 11, 16, 7, STEEL, 2)
    for dx in (-6, 6):
        oval(img, x + dx, end - 3, 1.5, 1, CREAM)


@lru_cache(maxsize=1)
def terminal():
    img = np.zeros((H * S, W * S, 3), "uint8")
    height = np.zeros(img.shape[:2], "f")
    box(img, 0, 0, W, 696, (133, 127, 120))
    # Six pairs of stub tracks. Keep the platforms clear of street trees.
    for i in range(6):
        x = 40 + 78 * i
        for offset in (-24, 24):
            u = x + offset
            box(img, u - 12, 0, 24, 645, (104, 105, 105))
            for y in range(0, 640, 6):
                line(img, [(u - 9, y), (u + 9, y)], (75, 69, 66), 2)
            for dx in (-5, 5):
                box(img, u + dx, 0, 2.5, 643, STEEL)
                box(img, u + dx, 0, 1, 643, (221, 218, 205))
            box(img, u - 10, 638, 20, 5, RED)
        box(img, x - 13, 0, 26, 654, (242, 186, 71))
        box(img, x - 11, 0, 22, 654, (216, 208, 191))
        for y in range(24, 640, 27):
            line(img, [(x - 11, y), (x + 11, y)], (172, 166, 155))
        if i in (1, 3, 4):
            consist(img, x + (24 if i == 3 else -24), 622 - i * 9)
        # Cantilevered shelters with glazed ridges, ribs and a deep fascia.
        for y in (228, 436):
            box(img, x - 9, y + 8, 29, 183, (77, 83, 85))
            box(img, x - 14, y, 28, 184, STEEL)
            box(img, x - 13, y + 1, 26, 179, CREAM)
            box(img, x, y + 1, 13, 179, (181, 194, 191))
            box(img, x - 3, y + 2, 6, 177, GLASS)
            for v in range(y + 9, y + 180, 15):
                line(img, [(x - 13, v), (x + 13, v)], (151, 160, 156))
            box(height, x - 14, y, 28, 184, 5)
    for v in (68, 196, 411):
        for u in range(4, 479, 78):
            line(img, [(u, v), (u, v + 19)], STEEL, 3)
            oval(img, u, v, 3, 2, CREAM)
        line(img, [(3, v), (474, v)], STEEL, 2)
        line(img, [(3, v - 1), (474, v - 1)], (199, 205, 203))
    # Concourse, headhouse and the setback forecourt facing Fourth.
    box(img, 0, 646, W, 196, (221, 200, 171))
    for u in range(0, W, 18):
        line(img, [(u, 646), (u, 841)], (202, 182, 155))
    for v in range(646, 842, 18):
        line(img, [(0, v), (481, v)], (202, 182, 155))
    for x, y, w, h in [(9, 670, 453, 77), (296, 658, 126, 103)]:
        box(img, x + 13, y + 24, w, h + 20, (161, 150, 132), 5)
        box(img, x, y, w, h + 33, STEEL)
        box(height, x, y, w, h + 33, 10)
        box(img, x + 2, y + h, w - 4, 31, GLASS)
        box(img, x + 2, y + h + 15, w - 4, 16, (47, 73, 80))
        for u in range(x + 4, x + w, 14):
            box(img, u, y + h, 3, 32, CREAM)
        box(img, x, y + h, w, 5, RED)
        box(img, x + 1, y + 1, w - 2, h - 2, CREAM)
        box(img, x + 5, y + 5, w - 10, h - 10, (178, 182, 177))
        for u in range(x + 10, x + w - 8, 12):
            line(img, [(u, y + 5), (u, y + h - 5)], (222, 223, 210))
        box(img, x + 9, y + 21, w - 18, 22, STEEL)
        for u in range(x + 11, x + w - 16, 10):
            box(img, u, y + 23, 8, 18, (135, 184, 191))
            box(img, u, y + 23, 8, 6, (197, 224, 221))
    for r, color in [(15, STEEL), (13, RED), (11, CREAM)]:
        oval(img, 359, 765, r, r, color)
    line(img, [(359, 756), (359, 765), (365, 767)], STEEL, 2)
    for x in (33, 99, 165, 231, 447):
        box(img, x, 810, 31, 12, STEEL, 4)
        box(img, x, 808, 30, 10, (96, 140, 78), 4)
        box(img, x, 808, 30, 4, (152, 179, 93), 2)
    return img, height


def landmark(view):
    i, j = (X - view.x) * S, (Y - view.y) * S
    a, b = max(0, i), max(0, j)
    r, d = min(view.w, i + W * S), min(view.h, j + H * S)
    if a >= r or b >= d:
        return
    img, height = terminal()
    dst = np.s_[b:d, a:r]
    src = np.s_[b - j : d - j, a - i : r - i]
    view.height[dst] = height[src]
    view.image[dst] = grade(img[src])
    view.kind[dst] = PLAZA
