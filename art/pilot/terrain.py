"""Make one continuous height field and extract roof steps across all tile edges."""

import json
import time

import cv2
import laspy
import numpy as np

from decks import remove_roads
from fetch import CACHE
from lidar import TMP, local
from survey import EDGE, STEP, equipment, solids

cv2.setNumThreads(1)
START = -2520
SIDE = 12544
VOID = -32768


def aggregate(ids, wait=False):
    # Half-metre cells, signed centimetres. Keep only the highest return and
    # highest class-2 ground return per cell. No point colours or imagery.
    surfaces = np.full((2, SIDE, SIDE), VOID, "int16")
    total = 0
    for count, key in enumerate(ids):
        path = CACHE / "ept-data" / f"{key}.laz"
        if wait:
            for _ in range(600):
                if path.exists():
                    break
                time.sleep(1)
        if not path.exists():
            raise FileNotFoundError(f"Run lidar.py first: {path}")
        laser = laspy.read(path, laz_backend=laspy.LazBackend.Lazrs)
        x, y = local(np.asarray(laser.x), np.asarray(laser.y))
        x = np.floor((x - START) / STEP).astype("i")
        y = np.floor((y - START) / STEP).astype("i")
        z = np.asarray(laser.z)
        cat = np.asarray(laser.classification)
        ok = (
            (x >= 0)
            & (x < SIDE)
            & (y >= 0)
            & (y < SIDE)
            & (z > -5)
            & (z < 360)
            & np.isin(cat, [1, 2, 6])
        )
        cm = np.minimum(np.rint(z[ok] * 100), 32767).astype("int16")
        a, b = x[ok], y[ok]
        g = cat[ok] == 2
        np.maximum.at(surfaces[0], (b, a), cm)
        np.maximum.at(surfaces[1], (b[g], a[g]), cm[g])
        total += len(a)
        if count % 100 == 0:
            print(count, key, total)
    print(total, "returns")
    return surfaces


def fill(grid):
    # Nearest classified return. Holes in open water must never become solid.
    dist, labels = cv2.distanceTransformWithLabels(
        (grid == VOID).astype("uint8"), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
    )
    lookup = np.zeros(labels.max() + 1, "f")
    valid = grid != VOID
    lookup[labels[valid]] = grid[valid]
    return lookup[labels], dist


def terrain(surfaces):
    z = np.zeros((SIDE, SIDE), "uint16")
    for y in range(0, SIDE, 896):
        for x in range(0, SIDE, 896):
            i = max(0, y - 144)
            j = max(0, x - 144)
            view = surfaces[:, i : y + 1040, j : x + 1040]
            if view[0].max() < 0:
                continue
            ground, _ = fill(view[1])
            ground = cv2.GaussianBlur(ground, (0, 0), 10)
            top, distance = fill(view[0])
            rel = cv2.medianBlur(top - ground, 5)
            rel[distance > 5] = 0
            z[y : y + 896, x : x + 896] = np.maximum(
                0, rel[y - i : y - i + 896, x - j : x - j + 896]
            )
    np.save(TMP / "height.npy", z)
    return z


def structures(z):
    # Label across the entire survey once. Extract each group in its own small
    # neighbourhood so the contour work scales with buildings, not canvas area.
    elevated = cv2.morphologyEx(
        (z > 540).astype("uint8"),
        cv2.MORPH_OPEN,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)),
    )
    remove_roads(elevated, START, STEP)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(elevated, connectivity=4)
    blocks = []
    fittings = []
    for i in range(1, n):
        x, y, w, h, area = stats[i].tolist()
        if area < 240:
            continue
        group = np.pad(
            (z[y : y + h, x : x + w] * (labels[y : y + h, x : x + w] == i)).astype("f")
            / 100,
            6,
        )
        # Smooth surfaces distinguish small roofs from clusters of foliage.
        # Keep multi-storey groups with steps even when only some portions are flat.
        if area < 2400:
            kernel = np.ones((3, 3), "uint8")
            variation = cv2.dilate(group, kernel) - cv2.erode(group, kernel)
            interior = cv2.erode((group > 0).astype("uint8"), kernel) > 0
            if np.sum((variation < 0.55) & interior) < 0.22 * np.sum(interior):
                continue
        offset = np.array([x - 6, y - 6]) * STEP + START + EDGE
        local_blocks = list(solids(group))
        if not local_blocks:
            continue
        for base, rise, pts in equipment(group, local_blocks):
            fittings.append([base, rise, np.round(pts + offset, 2).tolist()])
        for _, height, polys in local_blocks:
            blocks.append([i, height, [(ring + offset).tolist() for ring in polys]])
    print(len(blocks), "solids", len(fittings), "fittings")
    (TMP / "buildings.json").write_text(
        json.dumps({"solids": blocks, "equipment": fittings}, separators=(",", ":"))
    )


if __name__ == "__main__":
    import sys

    if "--reuse" in sys.argv:
        height = np.load(TMP / "height.npy")
    else:
        keys = json.loads((TMP / "keys.json").read_text())
        height = terrain(aggregate(keys, wait="--wait" in sys.argv))
    structures(height)
