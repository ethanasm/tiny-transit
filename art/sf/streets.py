"""Street finish at pedestrian scale. Draw junctions from the arms that meet there."""

import itertools
import math
from collections import defaultdict

import cv2 as cv
import numpy as np

AA = cv.LINE_AA
ASPHALT = (122, 129, 140)
WHITE = (255, 251, 226)


def stroke(img, p, c, w=1, closed=False):
    cv.polylines(img, [np.int32(p)], closed, c, w, AA)


def dashed(img, p, c, w, spacing, run, offset=0):
    phase = 0
    for a, b in itertools.pairwise(p):
        d = b - a
        length = math.hypot(*d)
        if length < 1:
            continue
        step = d / length
        base = a + np.array([-step[1], step[0]]) * offset
        for t in np.arange(phase, length, spacing):
            cv.line(
                img,
                tuple(np.int32(base + t * step)),
                tuple(np.int32(base + min(length, t + run) * step)),
                c,
                w,
                AA,
            )
        phase = (phase - length) % spacing


def arms(roads):
    junctions = defaultdict(list)
    for p, w, two, major, name in roads:
        if not name:
            continue
        for path in (p, p[::-1]):
            d = path - path[0]
            distances = np.hypot(*d.T)
            k = np.searchsorted(np.maximum.accumulate(distances), 112)
            k = min(k, len(path) - 1)
            if distances[k] < 20:
                continue
            # Split carriageways meet on a short diagonal spur. Take the bearing
            # from the outside of that spur, with a separate anchor per approach.
            a = max(0, k - 1)
            delta = path[k] - path[a]
            size = math.hypot(*delta)
            if size < 1:
                continue
            unit = delta / size
            normal = np.array([-unit[1], unit[0]])
            drift = np.clip(d[k] @ normal, -w * 0.55, w * 0.55)
            junctions[tuple(path[0])].append((unit, normal, w, major, name, drift))
    return junctions


def combined(approaches):
    # Separate carriageways can share a junction node. Use a single stripe
    # pattern spanning both carriageways, including their median.
    groups = []
    for arm in approaches:
        for group in groups:
            if group[0][4] == arm[4] and group[0][0] @ arm[0] > 0.84:
                group.append(arm)
                break
        else:
            groups.append([arm])
    for group in groups:
        if len(group) == 1:
            yield group[0]
            continue
        direction = sum(a[0] for a in group)
        u = direction / np.linalg.norm(direction)
        lo = min(a[5] - a[2] / 2 for a in group)
        hi = max(a[5] + a[2] / 2 for a in group)
        yield (
            u,
            np.array([-u[1], u[0]]),
            round(hi - lo),
            group[0][3],
            group[0][4],
            (lo + hi) / 2,
        )


def junctions(block, roads):
    img = block.image
    crossings = np.array([p[0] for (p,) in block.records("crossing")])
    for point, approaches in arms(roads).items():
        if len(approaches) < 3 or len({q[4] for q in approaches}) < 2:
            continue
        p = np.array(point)
        if np.any(p < -135) or np.any(p > len(img) + 135):
            continue
        marked = len(crossings) > 0 and np.any(
            np.linalg.norm(crossings - p, axis=1) < 78
        )
        major = any(q[3] for q in approaches)
        approaches = list(combined(approaches))
        draw = []
        for u, n, w, _, name, drift in approaches:
            cross = max(
                (
                    width
                    for axis, _, width, _, other, _ in approaches
                    if other != name and abs(u @ axis) < 0.78
                ),
                default=0,
            )
            if not cross:
                continue
            t = cross * 0.5 + 13
            v = p + t * u + drift * min(1, t / 83) * n
            # Clear the lane paint up to the stop line without paving over
            # the curbs of the crossing street.
            d = n * (w * 0.5 - 3)
            cv.fillConvexPoly(
                img, np.int32([p - d, v - d + 7 * u, v + d + 7 * u, p + d]), ASPHALT, AA
            )
            draw.append((v, u, n, w))
        for v, u, n, w in draw:
            if w < 36:
                continue
            if marked or major:
                for i in range(-w // 2 + 4, w // 2 - 2, 6):
                    a = v + n * i
                    stroke(img, [a - 7 * u, a + 7 * u], WHITE, 2)
                stroke(
                    img, [v + 13 * u + n * 3, v + 13 * u + n * (w / 2 - 3)], WHITE, 2
                )
            else:
                for side in (-6, 6):
                    a = v + side * u
                    stroke(
                        img,
                        [a - n * (w / 2 - 3), a + n * (w / 2 - 3)],
                        (230, 230, 213),
                        1,
                    )


def draw_streets(block):
    img = block.image
    roads = list(block.records("road"))
    for p, w, *_ in roads:
        stroke(img, p, (178, 164, 144), w + 25)
        stroke(img, p, (236, 224, 200), w + 22)
        stroke(block.lawn, p, 0, w + 29)
        stroke(block.reserved, p, 255, w + 3)
    for p, w, *_ in roads:
        stroke(img, p, (250, 240, 214), w + 7)
        stroke(img, p, (82, 92, 105), w + 3)
    for p, w, *_ in roads:
        stroke(img, p, ASPHALT, w)
    for p, w, two, major, name in roads:
        if two and w >= 46:
            stroke(img, p, (243, 193, 110), 2)
        lanes = (
            4
            if w >= 82 and major
            else 3
            if not two and w >= 64
            else 2
            if w >= 42
            else 1
        )
        for i in range(1, lanes):
            if not two or i * 2 != lanes:
                dashed(img, p, (219, 220, 213), 1, 26, 11, w * (i / lanes - 0.5))
        if w >= 56:
            for sign in (-1, 1):
                dashed(img, p, (159, 165, 171), 1, 24, 23, sign * (w / 2 - 4))
    for (p,) in block.records("transit"):
        stroke(img, p, (196, 85, 71), 13)
    junctions(block, roads)
    for key in ("rail", "track"):
        for (p,) in block.records(key):
            stroke(block.reserved, p, 255, 18)
            stroke(img, p, (74, 83, 93), 11)
            stroke(img, p, (225, 219, 200), 8)
            stroke(img, p, (126, 128, 127), 5)
            if key == "rail":
                dashed(img, p, (76, 88, 97), 3, 9, 3)
    for (p,) in block.records("platform"):
        if len(p) > 3 and np.array_equal(p[0], p[-1]):
            cv.fillPoly(img, [p], (242, 225, 186), AA)
            stroke(img, p, (104, 104, 98), 2, True)
            stroke(block.reserved, p, 255, 13, True)
        else:
            stroke(img, p, (86, 92, 99), 9)
            stroke(img, p, (250, 231, 172), 6)
            stroke(block.reserved, p, 255, 13)
