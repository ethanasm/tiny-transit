"""Index panes in the current illustration (read only). Run with Python, NumPy and
opencv-python-headless from the repo root. Writes only map/windows.json.

Replacement art can emit the same metadata directly from visible facade geometry.
Each light is [centre x, centre y, width, height, right edge drop, tone] in full
map pixels, y down. Tones 0..3 are glass, 4 a backlit elliptical clock face.
"""

import json
import random
from pathlib import Path

import cv2
import numpy as np

MAP = Path("web/public/map")


def glass(tile):
    # Look for the blue-grey glass inside the inked frames. Fit a sheared
    # rectangle from the column centres, keeping verticals vertical.
    image = cv2.imread(str(tile))
    hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
    blue = cv2.inRange(hsv, (86, 27, 73), (113, 168, 252))
    ink = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    blue[cv2.subtract(cv2.dilate(ink, np.ones((3, 3), np.uint8)), ink) > 41] = 0
    _, labels, boxes, _ = cv2.connectedComponentsWithStats(blue, connectivity=4)
    panes = []
    for i, (x, y, w, h, area) in enumerate(boxes):
        if not (4 <= w <= 25 and 4 <= h <= 32 and area >= 14 and area > 0.42 * w * h):
            continue
        if min(x, y) < 2 or x + w + 2 >= ink.shape[1] or y + h + 2 >= ink.shape[0]:
            continue
        # Both jambs should be darker than the glass. Reject blue roof trim,
        # pavement shadows and the bay, which have no such frames.
        yy, xx = np.where(labels[y : y + h, x : x + w] == i)
        interior = ink[y + yy, x + xx].mean()
        if (
            max(
                ink[y : y + h, x - 2 : x + 1].min(axis=1).mean(),
                ink[y : y + h, x + w - 1 : x + w + 2].min(axis=1).mean(),
            )
            > interior - 10
        ):
            continue
        dx = xx - xx.mean()
        slope = dx.dot(yy) / dx.dot(dx)
        height = area / w
        if abs(slope) > 1 or height < 3 or height > w * 3 or w > height * 3:
            continue
        if height < 0.60 * (np.ptp(yy - slope * xx) + 1):
            continue
        panes.append(
            (
                round(x + xx.mean() + 0.5),
                round(y + yy.mean() + 0.5),
                int(w),
                round(height),
                round(w * slope),
            )
        )
    # Require repetition on a facade. A pane may be an isolated lit room
    # but it should have neighbouring glass, lit or unlit.
    for x, y, w, h, drop in panes:
        if (
            sum(
                1
                for a, b, u, v, _ in panes
                if abs(a - x) < 42
                and abs(b - y) < 42
                and 0.55 * w <= u <= 1.8 * w
                and 0.48 * h <= v <= 2.1 * h
            )
            >= 3
        ):
            yield x, y, w, h, drop


def ferry(rng):
    # Clock and the three tiers of the campanile.
    yield [10420, 23990, 39, 30, 3, 4]
    for y, xs, w, h in [
        (23846, [10418, 10428], 5, 11),
        (23877, [10417, 10428], 6, 12),
        (23930, [10401, 10415, 10428, 10440], 7, 15),
    ]:
        for x in xs:
            yield [x, y + round((x - 10420) * 0.07), w, h, 1, rng.choice([0, 1])]
    # The arched transoms on the bay side. Keep the ribs, piers, clock
    # hands and changes of spacing visible even at the closest zoom.
    for i, x in enumerate(
        [
            9803,
            9858,
            9907,
            9960,
            10015,
            10066,
            10119,
            10171,
            10226,
            10278,
            10331,
            10386,
            10441,
            10494,
            10546,
            10598,
            10650,
            10703,
            10756,
            10807,
            10861,
            10912,
            10967,
        ]
    ):
        tone = rng.choice([0, 0, 1, 1, 2])
        for j in range(-3, 4):
            cx = x + j * 5.5
            bottom = 24204 + (cx - 9803) * 0.107
            h = [11, 10, 9, 6][abs(j)]
            yield [round(cx), round(bottom - h / 2), 4, h, 0, tone]
        if i < 8:
            for row in range(4):
                for j in range(-2, 3):
                    if rng.random() < 0.64:
                        cx = x + j * 10 + row * 0.5
                        cy = round(24210 + (cx - 9803) * 0.106 + row * 8)
                        # Street trees overlap the last row of this facade.
                        if row < 3 or min(abs(cx - tree) for tree in [9795, 9862, 9996, 10014, 10073]) > 9:
                            yield [round(cx), cy, 6, 5, 1, rng.choice([0, 1, 2])]
    # Lower storey. Mullion spacing changes past the doors in the middle.
    for col, xs in [
        (19, [484, 499, 510]),
        (
            20,
            [
                25,
                37,
                51,
                74,
                89,
                103,
                127,
                146,
                162,
                187,
                200,
                214,
                239,
                254,
                266,
                285,
                300,
                313,
                335,
                350,
                366,
                390,
                406,
                422,
                446,
                464,
                480,
                495,
                505,
            ],
        ),
        (21, [10, 20, 37, 52, 65, 73, 145, 155, 173, 182, 196, 207, 226]),
    ]:
        for x in xs:
            cx = col * 512 + x
            yield [cx, round(24272 + (cx - 10240) * 0.103), 6, 7, 1, rng.choice([0, 1, 2])]


def main():
    manifest = json.loads((MAP / "manifest.json").read_text())
    buildings = cv2.imread(str(MAP / "occlusion.png"), 0)
    scale = json.loads((MAP / "occlusion.json").read_text())["scale"]
    lights = list(ferry(random.Random(2)))
    for tile in sorted((MAP / "z0").glob("*.jpg")):
        col, row = map(int, tile.stem.split("_"))
        rng = random.Random(tile.stem)
        for x, y, w, h, drop in glass(tile):
            x += col * manifest["tileSize"]
            y += row * manifest["tileSize"]
            if not buildings[y // scale, x // scale]:
                continue
            if (9755 < x < 11010 and 24180 < y < 24370) or (10370 < x < 10465 and 23800 < y < 24096):
                continue
            if rng.random() < 0.46:
                lights.append([x, y, w, h, drop, rng.choice([0, 0, 1, 1, 1, 2, 2, 3])])
    # Wrap in small batches so the generated index stays diffable.
    header = json.dumps(dict(width=manifest["width"], height=manifest["height"]))
    rows = [json.dumps(lights[i : i + 12], separators=(",", ":"))[1:-1] for i in range(0, len(lights), 12)]
    (MAP / "windows.json").write_text(header[:-1] + ', "panes":[\n' + ",\n".join(rows) + "\n]}\n")
    print(len(lights), "lights")


if __name__ == "__main__":
    main()
