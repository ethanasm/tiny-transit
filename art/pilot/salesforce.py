"""Offline illustrated Salesforce Park study. Uses the shipping scene's projection and depth."""

import json
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from scipy.interpolate import CubicSpline

from blocks import BLOCK, SCALE
from lidar import A, B, K
from render import ROOF, WALL, WINDOW, write
from scene import Scene

HERE = Path(__file__).resolve().parent
INK = (60, 76, 77)
IVORY = (255, 247, 221)
PATH = (241, 207, 155)
S = SCALE


def point(x, y):
    return round(x * S), round(y * S)


def line(img, points, color, width=1, close=False):
    cv2.polylines(
        img,
        [np.rint(np.array(points) * S).astype("i")],
        close,
        color,
        max(1, round(width * S)),
        cv2.LINE_AA,
    )


def oval(img, x, y, rx, ry, color, width=-1):
    cv2.ellipse(
        img, point(x, y), point(rx, ry), 0, 0, 360, color, round(width * S), cv2.LINE_AA
    )


def box(img, x, y, w, h, color, r=0):
    if not r:
        cv2.rectangle(img, point(x, y), point(x + w, y + h), color, -1)
        return
    cv2.rectangle(img, point(x + r, y), point(x + w - r, y + h), color, -1)
    cv2.rectangle(img, point(x, y + r), point(x + w, y + h - r), color, -1)
    for a in (x + r, x + w - r):
        for b in (y + r, y + h - r):
            oval(img, a, b, r, r, color)


def dome(img, x, y, r):
    # Curved glazing bars seen obliquely, with a raised base and a northern reflection.
    oval(img, x + 5, y + 8, r + 5, r * 0.85 + 4, (87, 106, 83))
    for dy, size, c in [
        (3, 5, INK),
        (2, 4, (185, 173, 145)),
        (0, 4, IVORY),
        (0, 1, INK),
        (0, 0, (115, 159, 172)),
    ]:
        oval(img, x, y + dy, r + size, 0.85 * r + size, c)
    oval(img, x, y - r * 0.15, 0.94 * r, 0.71 * r, (174, 209, 213))
    oval(img, x - 4, y - r * 0.27, 0.7 * r, 0.5 * r, (217, 234, 231))
    for t in np.arange(-0.8, 0.81, 0.2):
        span = np.linspace(-1, 1, 42)
        bow = t * (1 - 0.27 * span**2)
        valid = span**2 + bow**2 <= 1
        for a, b in [(span, bow), (bow, span)]:
            coords = np.column_stack([x + r * a[valid], y + 0.85 * r * b[valid]])
            line(img, coords, (95, 126, 137), 1.4)
            line(img, coords - 0.65, IVORY, 0.7)


def tree(img, x, y, r, rng):
    # Irregular lobes and clustered highlights keep adjacent crowns distinct.
    col = np.array(
        [
            (63, 129, 87),
            (116, 157, 66),
            (80, 144, 77),
            (146, 170, 69),
            (57, 134, 111),
            (167, 120, 65),
        ]
    )[rng.choice(6, p=[0.2, 0.21, 0.29, 0.13, 0.14, 0.03])]
    a = np.arange(22) * np.pi / 11
    pts = (
        np.array([x, y])
        + np.column_stack([np.cos(a), 0.86 * np.sin(a)])
        * rng.uniform(0.85, 1.13, (22, 1))
        * r
    )

    def paint(q, c):
        cv2.fillPoly(img, [np.rint(q * S).astype("i")], tuple(map(int, c)), cv2.LINE_AA)

    paint(pts + [1, 2], (47, 83, 71))
    paint(pts, col * 0.78)
    paint((pts - [x, y]) * 0.91 + [x - r * 0.09, y - r * 0.12], col)
    for i in range(6):
        dx, dy = rng.uniform(-0.64, 0.28, 2) * r
        oval(
            img,
            x + dx,
            y + dy,
            r * 0.32,
            r * 0.25,
            tuple(map(int, np.minimum(255, col * [1.19, 1.12, 1] + [7, 8, 3]))),
        )


@lru_cache
def garden():
    # 320 x 1900 map pixels. Local y runs from the amphitheatre to Beale.
    img = np.zeros((1920 * S, 320 * S, 3), "uint8")
    clip = np.zeros(img.shape[:2], "uint8")
    box(clip, 0, 0, 319, 1898, 255, 42)
    box(img, 0, 0, 319, 1898, INK, 42)
    box(img, 2, 2, 315, 1894, IVORY, 41)
    box(img, 7, 7, 305, 1884, (158, 173, 159), 36)
    box(img, 11, 11, 297, 1876, (95, 138, 81), 33)
    guide = json.loads((HERE / "park-survey.json").read_text())["coverage"]
    coverage = np.array([list(row) for row in guide], dtype=float) / 9
    density = cv2.resize(coverage, (320 * S, 1920 * S), interpolation=cv2.INTER_LINEAR)
    # The source is a canopy guide. Set the palette here to leave out photographic shadows.
    colors = np.array([[190, 178, 134], [156, 174, 93], [111, 157, 79], [79, 128, 84]])
    inside = np.zeros_like(clip)
    box(inside, 13, 13, 293, 1872, 1, 32)
    img[inside > 0] = colors[np.minimum(3, (density[inside > 0] * 4).astype(int))]
    rng = np.random.default_rng(510)
    lawns = [
        (156, 89, 107, 60),
        (154, 371, 81, 80),
        (144, 508, 80, 47),
        (144, 775, 88, 117),
        (169, 1641, 88, 84),
    ]
    for x, y, rx, ry in lawns:
        oval(img, x + 2, y + 1, rx + 3, ry + 3, (88, 131, 72))
        oval(img, x, y, rx, ry, (165, 197, 95))
        oval(img, x - 3, y - 6, rx * 0.93, ry * 0.91, (179, 205, 105))
        for _ in range(100):
            u, v = rng.uniform(-0.9, 0.9, 2)
            if u * u + v * v < 0.76:
                oval(img, x + u * rx, y + v * ry, 1.4, 0.8, (157, 188, 96))
    # The loop narrows beside the gardens and opens out around the central plaza.
    ys = [
        28,
        74,
        159,
        245,
        340,
        465,
        560,
        660,
        760,
        850,
        940,
        1040,
        1130,
        1240,
        1330,
        1430,
        1540,
        1650,
        1760,
        1858,
    ]
    west = [
        62,
        53,
        70,
        55,
        72,
        50,
        63,
        58,
        45,
        66,
        82,
        69,
        52,
        70,
        75,
        59,
        46,
        60,
        49,
        63,
    ]
    east = [
        259,
        263,
        251,
        271,
        248,
        273,
        255,
        246,
        268,
        251,
        264,
        243,
        265,
        251,
        248,
        263,
        256,
        269,
        247,
        259,
    ]
    paths = []
    y = np.arange(28, 1859, 2)
    for xs in [west, east]:
        paths.append(np.column_stack([CubicSpline(ys, xs)(y), y]))
    paths.extend(
        [
            [(62, 28), (112, 26), (193, 24), (259, 28)],
            [(63, 1858), (144, 1868), (218, 1861), (259, 1858)],
        ]
    )
    for y in [170, 267, 454, 556, 898, 1144, 1412, 1766]:
        paths.append(
            [(np.interp(y, ys, west), y), (147, y + 5), (np.interp(y, ys, east), y)]
        )
    for path in paths:
        for color, w in [((87, 103, 70), 21), ((255, 236, 188), 17), (PATH, 13)]:
            line(img, path, color, w)
    # Amphitheatre, stage canopy and access stairs.
    for r in [84, 72, 60, 48]:
        for d, col in [(4, (136, 126, 94)), (2, IVORY)]:
            cv2.ellipse(
                img,
                point(160, 176),
                point(r + d, (r + d) * 0.64),
                0,
                200,
                340,
                col,
                3 * S,
                cv2.LINE_AA,
            )
    box(img, 86, 169, 145, 93, (214, 193, 164), 12)
    box(img, 112, 164, 107, 64, INK, 6)
    box(img, 113, 154, 104, 63, (183, 178, 160), 5)
    box(img, 112, 151, 104, 60, IVORY, 4)
    for k in range(5):
        box(img, 120 + 18 * k, 158, 13, 42, (205, 219, 216), 2)
    # Narrow footbridge and the long bus-activated fountain beside the walk.
    for y in [459, 907]:
        for dy, c, w in [
            (4, INK, 14),
            (0, (161, 101, 56), 12),
            (-4, IVORY, 2),
            (4, IVORY, 2),
        ]:
            line(img, [(61, y + dy), (255, y + dy)], c, w)
    channel = [(283 + 7 * np.sin(q / 52), q) for q in range(340, 1010, 3)]
    for c, w in [(INK, 16), ((200, 232, 225), 13), ((68, 164, 183), 9)]:
        line(img, channel, c, w)
    for x, y in channel[::4]:
        line(
            img,
            [(x - 2, y + 1), (x, y - rng.uniform(2, 10)), (x + 2, y + 1)],
            (220, 249, 241),
            1.6,
        )
    # Main plaza, curved borders and a small pergola either side of the oculus.
    box(img, 94, 914, 129, 268, (218, 191, 157), 43)
    box(img, 32, 1112, 265, 103, (232, 205, 170), 29)
    for i in range(6):
        line(img, [(66 + i * 30, 1112), (66 + i * 30, 1206)], (200, 170, 131), 1)
    for x in [58, 214]:
        box(img, x + 4, 1101, 60, 101, (141, 114, 89), 6)
        for y in range(1097, 1197, 10):
            line(img, [(x, y), (x + 57, y)], IVORY, 5)
    for x, y, r in [(162, 586, 38), (160, 1161, 33), (171, 1282, 52)]:
        dome(img, x, y, r)
    for y in [1420, 1756]:
        box(img, 109, y, 104, 45, INK, 6)
        box(img, 110, y - 5, 102, 44, IVORY, 6)
        for k in range(9):
            line(img, [(119 + 10 * k, y), (119 + 10 * k, y + 31)], (178, 192, 185), 2)
    # Scatter small groups on the measured vegetation, keeping paths and lawns clear.
    crowns = []
    for i, row in enumerate(coverage):
        for j, cover in enumerate(row):
            x, y = (
                (j + 0.5) * 16 + rng.uniform(-6, 6),
                (i + 0.5) * 12 + rng.uniform(-4, 4),
            )
            if y > 1876 or y < 16 or x < 13 or x > 306:
                continue
            if any(
                ((x - u) / rx) ** 2 + ((y - v) / ry) ** 2 < 0.92
                for u, v, rx, ry in lawns
            ):
                continue
            if 88 < x < 234 and (
                135 < y < 271
                or 535 < y < 635
                or 1100 < y < 1340
                or 1400 < y < 1470
                or 1740 < y < 1810
            ):
                continue
            if min(abs(x - np.interp(y, ys, xs)) for xs in [west, east]) < 13:
                continue
            if 266 < x < 300 and 330 < y < 1010:
                continue
            if rng.random() > 0.43 * cover:
                continue
            r = rng.uniform(7, 18)
            if any(
                (x - u) ** 2 + (y - v) ** 2 < (0.76 * (r + t)) ** 2
                for u, v, t in crowns[-38:]
            ):
                continue
            crowns.append((x, y, r))
    for x, y, r in crowns:
        oval(img, x + r * 0.46, y + r * 0.36, r * 1.03, r * 0.77, (75, 103, 66))
    for x, y, r in crowns:
        tree(img, x, y - 4, r, rng)
    for y in range(70, 1840, 69):
        x = np.interp(y, ys, west) + 9
        line(img, [(x, y), (x, y + 11)], INK, 5)
        line(img, [(x - 1, y), (x - 1, y + 11)], (181, 104, 58), 3)
    # Drought-tolerant beds along the paths, clustered blooms, and palms with
    # narrow arcing fronds at the main plaza.
    for i in range(95):
        x, y = rng.integers([18, 38], [300, 1840])
        if coverage[y // 12, x // 16] < 0.75:
            continue
        if x > 268 and 334 < y < 1018:
            continue
        if any(
            ((x - u) / rx) ** 2 + ((y - v) / ry) ** 2 < 0.95 for u, v, rx, ry in lawns
        ):
            continue
        if not (x < 48 or x > 269 or (280 < y < 1080 and 94 < x < 220)):
            continue
        col = [(255, 188, 114), (214, 150, 187), (250, 225, 134), (255, 236, 198)][
            i % 4
        ]
        for dx, dy in rng.normal(0, 4, (12, 2)):
            oval(img, x + dx, y + dy, 1.9, 1.3, col)
    for x, y in [
        (105, 969),
        (205, 969),
        (105, 1021),
        (205, 1021),
        (105, 1073),
        (205, 1073),
        (89, 1266),
        (247, 1266),
    ]:
        line(img, [(x + 8, y + 21), (x, y + 14), (x, y)], (116, 90, 62), 4)
        for a in np.arange(10) * np.pi / 5:
            dx, dy = 21 * np.cos(a), 16 * np.sin(a)
            arc = [(x, y), (x + dx * 0.54, y + dy * 0.58 - 5), (x + dx, y + dy)]
            line(img, arc, (37, 96, 78), 5)
            line(img, arc[:-1], (147, 180, 80), 2)
    # Pedestrians give the model a consistent sense of scale at street zoom.
    for y in rng.integers(60, 1810, 46):
        x = np.interp(y, ys, west if rng.random() < 0.5 else east) + rng.uniform(-4, 4)
        oval(img, x + 3, y + 2, 4, 2, (161, 128, 96))
        line(img, [(x, y + 2), (x, y - 2)], INK, 2)
        oval(
            img,
            x,
            y - 3,
            2.6,
            2.8,
            [(187, 63, 49), (31, 92, 121), IVORY, (234, 152, 47)][int(y) % 4],
        )
        oval(img, x, y - 6, 1.75, 1.75, (83, 63, 48))
    return img, clip


def paste(view, img, mask, x, y, height, kind=ROOF):
    """Clip a local landmark to this block and test it against existing geometry."""
    i, j = point(x - view.x, y - view.y)
    a, b = max(0, i), max(0, j)
    r, d = min(view.w, i + img.shape[1]), min(view.h, j + img.shape[0])
    if r <= a or d <= b:
        return
    dst = np.s_[b:d, a:r]
    src = np.s_[b - j : d - j, a - i : r - i]
    z = np.broadcast_to(height, mask.shape)[src]
    keep = (mask[src] > 0) & (view.height[dst] <= z)
    view.height[dst][keep] = z[keep]
    view.kind[dst][keep] = np.broadcast_to(kind, mask.shape)[src][keep]
    view.image[dst][keep] = img[src][keep]


@lru_cache
def tower():
    """Solve for elevation on the front of a rounded, tapering glass shell."""
    # 2023 survey top at 322.5 m, with a broad footprint and a smaller crown.
    peak = 322.5
    y, x = np.ogrid[: 1480 * S, : 380 * S]
    x = (x.astype("f") + 0.5) / S - 190
    y = (y.astype("f") + 0.5) / S - 1350
    z = np.clip(-y / K, 0, peak)
    for _ in range(6):
        radius = 173 - 73 * (z / peak) ** 2.7
        t = x / radius
        front = 0.705 * radius * np.maximum(0, 1 - abs(t) ** 3.3) ** (1 / 3.3)
        elev = (front - y) / K
        z = np.clip(elev, 0, peak)
    angle = np.arcsin(np.clip(t, -1, 1))
    visible = (abs(t) < 1) & (elev >= 0) & (elev <= peak)
    # Floor bands follow the same curvature as the glass. Tighten the louvres at the crown.
    f = np.where(z < 291, z / 4.85, 60 + (z - 291) / 2.75)
    pane = (f % 1 > 0.13) & (f % 1 < 0.86)
    col = (angle * 42 / np.pi) % 1
    sun = np.exp(-(((t + 0.48) / 0.46) ** 2))
    sky = z / peak
    shine = 15 * np.sin(6 * angle + sky * 2) + 11 * np.cos(23 * angle - sky * 4)
    reflection = 6 * np.sin(89 * angle + np.floor(f) * 0.4) + 3 * np.cos(61 * angle)
    light = 43 * sun + sky * 30 + shine + reflection
    img = np.stack([65 + light, 116 + light * 0.84, 139 + light * 0.74], axis=2)
    img[col < 0.075] += 33
    img[(col > 0.92) & (col < 0.98)] -= 14
    img[~pane] = np.array([188, 204, 203]) + sun[~pane, None] * 36
    img[(f % 1) < 0.06] = [255, 253, 240]
    img[(f % 1 > 0.13) & (f % 1 < 0.20)] -= 28
    img[(f % 1 > 0.85) & (f % 1 < 0.91)] = [124, 146, 150]
    img[abs(t) > 0.988] *= 0.73
    img = np.clip(img, 0, 255).astype("uint8")
    kind = np.where(pane, WINDOW, WALL).astype("uint8")
    # Rounded roof cap, perimeter walk, service rail and screened equipment.
    mask = visible.astype("uint8")
    a = np.linspace(0, 2 * np.pi, 160)
    unit = np.column_stack([np.cos(a), 0.705 * np.sin(a)])
    unit /= ((abs(np.cos(a)) ** 3.3 + abs(np.sin(a)) ** 3.3) ** (1 / 3.3))[:, None]
    center = np.array([190, 1350 - peak * K])
    cap = np.zeros_like(mask)
    for r, c in [
        (100, INK),
        (98, IVORY),
        (92, (177, 186, 184)),
        (88, (99, 111, 122)),
        (84, (168, 167, 164)),
    ]:
        pts = np.rint((center + unit * r) * S).astype("i")
        cv2.fillPoly(img, [pts], c, cv2.LINE_AA)
        cv2.fillPoly(cap, [pts], 1)
    for t in np.arange(0, len(unit) - 1, 4):
        line(img, [center + unit[t] * 90, center + unit[t] * 97], (117, 132, 144), 0.8)
    for h in range(35, 137, 5):
        line(img, [(148, h), (224, h)], (160, 159, 158), 0.7)
    box(img, 123, 41, 58, 61, (97, 108, 119), 16)
    for k in range(4):
        box(img, 127, 46 + 14 * k, 49, 9, (229, 224, 210), 4)
    for i in range(3):
        line(
            img,
            [(137, 121 - 6 * i), (211, 121 - 6 * i), (240, 109 - 6 * i), (240, 65)],
            (113, 118, 121),
            3,
        )
    line(img, [(192, 42), (192, 134)], IVORY, 6)
    mask[cap > 0] = 1
    kind[cap > 0] = ROOF
    z[mask == 0] = 0
    z[cap > 0] = peak
    return img, mask, z, kind


def ramp(view):
    # The elevated bus approach sweeps into the southwest corner of the terminal.
    img = np.zeros((390 * S, 720 * S, 3), "uint8")
    mask = np.zeros(img.shape[:2], "uint8")
    x = np.arange(720)
    y = 310 - 210 * (0.5 - 0.5 * np.cos(np.pi * x / 720))

    def stripe(offset, c, w):
        q = np.column_stack([x, y + offset])
        line(img, q, c, w)
        line(mask, q, 255, w)

    for offset, c, width in [
        (18, INK, 83),
        (12, (148, 148, 139), 83),
        (0, INK, 86),
        (0, IVORY, 82),
        (0, (145, 150, 152), 73),
        (0, (69, 82, 97), 62),
        (0, (235, 189, 88), 2),
    ]:
        stripe(offset, c, width)
    for offset in [-28, 28]:
        stripe(offset, IVORY, 1.6)
    for at in range(0, 720, 20):
        line(img, [(at, y[at] + 37), (at, y[at] + 54)], (86, 101, 111), 1.4)
    paste(view, img, mask, 7735, 20050, 14, WALL)
    mask.fill(0)
    # Twin frames and the fan of stays over the curved deck.
    for offset in [-36, 36]:
        for end in [172, 231, 286, 343, 495, 548, 598, 647]:
            start = (419, y[419] + offset - 117)
            foot = (end, y[end] + offset)
            line(img, [start, foot], (74, 85, 96), 3)
            line(img, [start, foot], IVORY, 1.6)
            line(mask, [start, foot], 255, 3)
        pylon = [(419, y[419] + offset + 2), (419, y[419] + offset - 130)]
        for color, width in [(INK, 14), ((201, 205, 194), 10), (IVORY, 4)]:
            line(img, pylon, color, width)
        line(mask, pylon, 255, 14)
    paste(view, img, mask, 7735, 20050, 38, WALL)


class ParkScene(Scene):
    def __init__(self, x, y):
        super().__init__(x, y)

        self.near_park = (
            self.x < 9140
            and self.x + self.w / self.s > 7730
            and self.y < 22080
            and self.y + self.h / self.s > 19980
        )
        if not self.near_park:
            return

        # Exclude the survey's stepped crown and false roof boxes above the tree canopy.
        def keep(row):
            _, z, rings = row
            x, y = (np.asarray(rings[0]) @ A.T + B).mean(axis=0)
            return not (
                z > 250
                and 8800 < x < 9100
                and 21200 < y < 21500
                or 25 < z < 32
                and 8400 < x < 8780
                and 21100 < y < 22100
            )

        self.data["solids"] = [r for r in self.data["solids"] if keep(r)]

        # The terrace detector mistakes tree tops and skylights for HVAC boxes.
        def keep_fitting(row):
            base, _, corners = row
            x, y = (np.asarray(corners) @ A.T + B).mean(axis=0)
            return not (
                8430 < x < 8765
                and 20120 < y < 22070
                and base < 32
                or 8800 < x < 9100
                and 21200 < y < 21500
                and base > 250
            )

        self.data["equipment"] = [r for r in self.data["equipment"] if keep_fitting(r)]

    def buildings(self):
        super().buildings()
        if not self.near_park:
            return
        ramp(self)
        # Silver scalloped screen below the planted rim, visible at the Beale Street end.
        screen = np.zeros((105 * S, 320 * S, 3), "uint8")
        for y in range(105):
            shade = 133 + 22 * np.cos(y / 10)
            screen[y * S : (y + 1) * S] = [shade, shade + 21, shade + 25]
        for x in range(0, 320, 8):
            line(screen, [(x, 0), (x - 5, 52), (x, 105)], IVORY, 2)
        for y in range(0, 105, 10):
            line(screen, [(0, y), (320, y)], (108, 132, 139), 1)
        # Curve the return at both ends of the screen.
        edge = np.zeros(screen.shape[:2], "uint8")
        box(edge, 0, 0, 319, 104, 255, 26)
        paste(self, screen, edge, 8435, 21933, 24, WALL)
        roof, mask = garden()
        paste(self, roof, mask, 8435, 20057, 24)
        # Short elevated walkway from the main plaza toward Salesforce Tower.
        walk = np.full((37 * S, 185 * S, 3), [167, 171, 166], "uint8")
        box(walk, 0, 0, 184, 25, IVORY)
        box(walk, 0, 3, 184, 18, (218, 189, 147))
        for x in range(4, 184, 12):
            line(walk, [(x, 0), (x, 21)], (176, 144, 108), 1)
        line(walk, [(0, 34), (184, 34)], INK, 2)
        paste(self, walk, np.ones(walk.shape[:2], "uint8"), 8692, 21210, 24, WALL)
        img, mask, z, kind = tower()
        paste(self, img, mask, 8755, 19980, z, kind)


def preview(scene):
    full = np.empty((3 * BLOCK, 2 * BLOCK, 3), "uint8")
    for i in range(2):
        for j in range(3):
            img, *_ = scene(7680 + i * BLOCK, 19456 + j * BLOCK).compose()
            full[j * BLOCK : (j + 1) * BLOCK, i * BLOCK : (i + 1) * BLOCK] = img
    return full[300:2732, 192:1792]


if __name__ == "__main__":
    out = HERE / "previews"
    out.mkdir(exist_ok=True)
    for name, scene in [("before", Scene), ("after", ParkScene)]:
        write(out / f"park-{name}.png", preview(scene))
