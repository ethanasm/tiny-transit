"""The Caltrain approach at Fourth & King, between Seventh and Townsend."""

import cv2 as cv
import numpy as np
from scipy.interpolate import CubicSpline
from streets import ASPHALT, stroke

AA = cv.LINE_AA
INK = (66, 73, 81)


def is_rail_structure(g):
    # The footprint survey includes two over-track structures and the long
    # curved barrier by Berry Street. None have residential facades.
    return g in (21504, 21505, 23955, 15006522)


def berry_drive(block):
    # The OSM service drive joins the city survey at the bend in Berry.
    for p, style, _ in block.records("rec_path"):
        if (
            style == "drive"
            and np.linalg.norm((p[0] + block.origin) / 64 - [1019.91, 528.61]) < 0.1
        ):
            return p


def ground(block):
    for (boundary,) in block.records("caltrain_yard"):
        drive = berry_drive(block)
        if drive is not None:
            # Planted verge behind the retaining wall. Reserve enough room
            # at either end for the Berry junction and parking lot.
            points, normals = curve(drive[1:-1])
            strip = points - 44 * normals
            stroke(block.image, strip, (150, 178, 97), 40)
            stroke(block.image, strip, (171, 193, 110), 29)
            for i, (p, _) in enumerate(along(strip, 44)):
                block.trees.append((*map(int, p), 13 + i % 4))
        cv.fillPoly(block.image, [boundary], (189, 180, 159), AA)
        cv.fillPoly(block.reserved, [boundary], 255)
        cv.fillPoly(block.lawn, [boundary], 0)
        # A low retaining wall with evenly spaced caps, following the land
        # parcel rather than the faceted outline of the lidar extrusion.
        stroke(block.image, boundary + (4, 5), (135, 128, 116), 7, True)
        stroke(block.image, boundary, INK, 6, True)
        stroke(block.image, boundary, (235, 225, 205), 3, True)
        for p, _ in along(boundary, 33):
            cv.circle(block.image, tuple(p), 4, INK, -1, AA)
            cv.circle(block.image, tuple(p), 2, (239, 231, 209), -1, AA)


def along(points, gap):
    """Sample by chainage, so sleepers stay evenly spaced on either side of a seam."""
    steps = np.diff(points, axis=0)
    length = np.linalg.norm(steps, axis=1)
    s = np.r_[0, length.cumsum()]
    for d in np.arange(gap / 2, s[-1], gap):
        k = np.searchsorted(s, d, side="right") - 1
        unit = steps[k] / length[k]
        yield np.rint(points[k] + (d - s[k]) * unit).astype("i"), unit[::-1] * [-1, 1]


def curve(path):
    p = path[np.r_[True, np.any(np.diff(path, axis=0), axis=1)]]
    if len(p) < 2:
        return None
    s = np.r_[0, np.linalg.norm(np.diff(p, axis=0), axis=1).cumsum()]
    spline = CubicSpline(s, p, bc_type="natural")
    d = np.linspace(0, s[-1], int(s[-1] // 5) + 2)
    tangent = spline(d, 1)
    normal = (
        tangent[:, ::-1]
        * [-1, 1]
        / np.maximum(0.001, np.linalg.norm(tangent, axis=1, keepdims=True))
    )
    return spline(d), normal


def tracks(block):
    for (boundary,) in block.records("caltrain_yard"):
        drive = berry_drive(block)
        if drive is not None:
            for p, _, _, _, street in block.records("road"):
                if street == "BERRY EXTENSION" and np.linalg.norm(p[0] - drive[0]) < 36:
                    stroke(block.image, [drive[1], drive[0], p[0]], ASPHALT, 28)
                    stroke(
                        block.image,
                        [drive[1], (drive[1] + drive[0]) / 2],
                        (148, 150, 152),
                        28,
                    )
        # Keep the street crossings and the rails continuing south intact.
        mask = np.zeros_like(block.reserved)
        cv.fillPoly(mask, [boundary], 255, AA)
        # The survey parcel cuts diagonally across the tracks south of
        # Mission Creek. Carry the rail finish underneath the I-280 ramp.
        bridge = np.array(
            [
                [1032, 542],
                [1034.7, 542.47],
                [1035.97, 544.47],
                [1037.64, 546.61],
                [1034, 545],
            ]
        )
        cv.fillPoly(mask, [np.rint(bridge * 64).astype("i") - block.origin], 255, AA)
        if not mask.any():
            continue
        bed = block.image.copy()
        paths = []
        for (path,) in block.records("rail"):
            line = curve(path)
            if line is None:
                continue
            points, normal = line
            paths.append((points, normal))
            stroke(bed, np.rint(points), (151, 143, 128), 27)
        for points, _ in paths:
            stroke(bed, np.rint(points), (126, 123, 115), 19)
        for points, _ in paths:
            for p, n in along(points, 6):
                stroke(bed, [p - 8 * n, p + 8 * n], (90, 83, 76), 2)
        for points, normal in paths:
            for offset in (-4, 4):
                rail = np.rint(16 * (points + offset * normal)).astype("i")
                cv.polylines(bed, [rail], False, (54, 62, 70), 3, AA, shift=4)
                cv.polylines(bed, [rail], False, (232, 228, 212), 1, AA, shift=4)
        # The storage tracks have real stub ends, unlike the through line.
        # Mark the buffer stops facing Seventh and the short maintenance spurs.
        for points, normal in paths:
            x, y = (points[-1] + block.origin) / 64
            if 1005 < x < 1007 and 521 < y < 524 or (1009 < x < 1013 and 521 < y < 523):
                p, n = points[-1], normal[-1]
                bar = [p - 9 * n, p + 9 * n]
                stroke(bed, bar, INK, 7)
                stroke(bed, bar, (225, 83, 54), 4)
                stroke(bed, [p - 3 * n, p + 3 * n], (255, 235, 199), 3)
        cv.copyTo(bed, mask, block.image)
