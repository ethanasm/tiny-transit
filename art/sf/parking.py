"""Striped parking bays aligned to measured aisles or the lot's long edge."""

import itertools

import cv2 as cv
import numpy as np

AA = cv.LINE_AA
PAINT = (250, 244, 216)
CARS = ((221, 224, 222), (66, 80, 96), (121, 148, 166), (177, 95, 76), (245, 242, 222))


def obstacles(block):
    # The paths and roads are painted after parking. Leave room for their
    # full outlines and sidewalks so they never slice a parked car in two.
    mask = np.zeros(block.image.shape[:2], np.uint8)
    for p, _, w in block.records("rec_path"):
        cv.polylines(mask, [p], False, 255, w + 5)
    for p, w, *_ in block.records("road"):
        cv.polylines(mask, [p], False, 255, w + 26)
    for p, *_ in block.records("building"):
        cv.fillPoly(mask, [p], 255)
    return mask


def stalls(ground, drives, origin, shape):
    # Use the complete, untranslated feature to anchor rows across tiles.
    center, (w, h), angle = cv.minAreaRect(ground)
    if h > w:
        w, h, angle = h, w, angle + 90
    angle = np.radians(angle)
    axis = np.array([np.cos(angle), np.sin(angle)])
    normal = np.array([-axis[1], axis[0]])
    center = np.asarray(center) - origin
    # Give surveyed aisles priority. The front of each car faces away
    # from the drive lane. A 16 x 24 pixel bay measures about 2.7 x 4.1 m.
    for path, width in drives:
        for a, b in itertools.pairwise(path):
            d = b - a
            length = np.hypot(*d)
            count = int(length // 16)
            if count == 0:
                continue
            u = d / length
            n = np.array([-u[1], u[0]])
            for i in range(count):
                mid = (a + b) / 2 + (i - (count - 1) / 2) * 16 * u
                for side in (-1, 1):
                    yield mid + (width / 2 + 16) * side * n, u, side * n, True
    # In unsurveyed areas, pairs of bays share a back edge with an
    # intervening six-metre drive aisle between rows.
    count = max(1, int(w // 16))
    rows = max(1, int((h + 34) // 84))
    corners = (
        np.array([[0, 0], [shape[1], 0], [0, shape[0]], [shape[1], shape[0]]]) - center
    )

    def visible(direction, step, n):
        indices = (corners @ direction) / step + (n - 1) / 2
        return range(max(0, int(indices.min()) - 1), min(n, int(indices.max()) + 2))

    cols = visible(axis, 16, count)
    for j in visible(normal, 84, rows):
        base = center + (j - (rows - 1) / 2) * 84 * normal
        for i in cols:
            mid = base + (i - (count - 1) / 2) * 16 * axis
            for side in (-1, 1):
                yield mid + 12 * side * normal, axis, -side * normal, False


def lot(block, p):
    img = block.image
    cv.fillPoly(img, [p], (157, 158, 155), AA)
    cv.polylines(img, [p], True, (241, 232, 207), 4, AA)
    cv.polylines(img, [p], True, (105, 111, 111), 1, AA)
    if cv.contourArea(p) < 420:
        return
    if not hasattr(block, "_parking_obstacles"):
        block._parking_obstacles = obstacles(block)
    x, y, w, h = cv.boundingRect(p)
    if w < 15 or h < 15:
        return
    drives = [
        (q, width) for q, kind, width in block.records("rec_path") if kind == "drive"
    ]
    # Keep the inferred grid out of measured rows, even where a few cars
    # would fit sideways in the gap between their back edges.
    mapped = np.zeros(img.shape[:2], np.uint8)
    for q, width in drives:
        cv.polylines(mapped, [q], False, 255, width + 96)
    free = np.zeros(img.shape[:2], np.uint8)
    cv.fillPoly(free, [p], 255)
    cv.polylines(free, [p], True, 0, 4)
    cv.bitwise_and(free, cv.bitwise_not(block._parking_obstacles), dst=free)
    # Use the same availability test for cars and stripes. A partial bay is
    # discarded as a whole, not cropped to the lot boundary or the driveway.
    for mid, axis, normal, surveyed in stalls(
        p + block.origin, drives, block.origin, img.shape
    ):
        cx, cy = np.rint(mid).astype(int)
        if not (
            16 <= cx < free.shape[1] - 16
            and 16 <= cy < free.shape[0] - 16
            and x <= cx < x + w
            and y <= cy < y + h
            and free[cy, cx]
            and (surveyed or not mapped[cy, cx])
        ):
            continue

        def rect(left, top, right, bottom, mid=mid, axis=axis, normal=normal):
            a, b = mid + left * axis, mid + right * axis
            return np.rint(
                [
                    a + top * normal,
                    b + top * normal,
                    b + bottom * normal,
                    a + bottom * normal,
                ]
            ).astype("i")

        roi = free[cy - 16 : cy + 16, cx - 16 : cx + 16]
        footprint = np.zeros_like(roi)
        cv.fillConvexPoly(footprint, rect(-7, -11, 7, 11) - [cx - 16, cy - 16], 255)
        if cv.countNonZero(cv.bitwise_and(footprint, cv.bitwise_not(roi))):
            continue
        cv.subtract(roi, footprint, dst=roi)
        cv.polylines(img, [rect(-8, -12, 8, 12)[[1, 2, 3, 0]]], False, PAINT, 1, AA)
        gx, gy = (cx, cy) + block.origin
        seed = (int(gx) * 73856093 ^ int(gy) * 19349663) % 997
        if seed < 290:
            continue
        cv.fillConvexPoly(img, rect(-4, -9, 6, 11), (91, 97, 101), AA)
        cv.fillConvexPoly(img, rect(-5, -10, 5, 10), CARS[seed % len(CARS)], AA)
        for wind in (-7, 4):
            cv.fillConvexPoly(img, rect(-4, wind, 4, wind + 3), (62, 82, 96), AA)
