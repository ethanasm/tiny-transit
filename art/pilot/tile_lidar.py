"""Render all corridor levels and masks on the same pixel grid as the app."""

import json
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np
from shapely.geometry import Polygon

from blocks import BLOCK, HEIGHT, PAD, WIDTH, Block, blocks
from city import ASPHALT, RED, WATER, ground
from decks import draw_decks
from ferry import CLOCK
from lidar import BOXES, EXTENT, MAP, OUT, TMP, A, B, K
from render import GROUND, WINDOW

cv2.setNumThreads(1)
TILE = 512
FOG = (234, 238, 243)


def inside(x, y, size):
    result = np.zeros((size, size), "uint8")
    for left, top, right, bottom in BOXES:
        if left < x + size and right > x and top < y + size and bottom > y:
            result[max(0, top - y) : bottom - y, max(0, left - x) : right - x] = 1
    return result


def panes(glass, x, y, depth):
    # Connected components in actual visible glazing at z0. The padded border
    # owns no pane centres and lets us recover windows that cross a tile edge.
    n, labels, stats, centres = cv2.connectedComponentsWithStats(glass, connectivity=4)
    results = []
    for i in range(1, n):
        u, v = np.rint(centres[i] + 0.5).astype(int)
        a, b, w, h, area = stats[i].tolist()
        if not (PAD <= u < PAD + BLOCK and PAD <= v < PAD + BLOCK):
            continue
        if not (4 <= w <= 25 and 4 <= h <= 32 and area >= 14 and area > 0.52 * w * h):
            continue
        cx = int(x + u - PAD)
        cy = int(y + v - PAD)
        if not depth[(v - PAD) // 4, (u - PAD) // 4]:
            continue
        seed = ((cx * 73856093) ^ (cy * 19349663)) & 0xFFFFFFFF
        if seed % 100 >= 18:
            continue
        yy, xx = np.where(labels[b : b + h, a : a + w] == i)
        dx = xx - xx.mean()
        slope = dx.dot(yy) / dx.dot(dx)
        if abs(slope) > 1 or area / w < 4:
            continue
        if area / w < 0.7 * (np.ptp(yy - slope * xx) + 1):
            continue
        results.append(
            [
                cx,
                cy,
                w - 1,
                round(area / w) - 1,
                round((w - 1) * slope),
                seed // 100 % 4,
            ]
        )
    return results


class Scene(Block):
    def tree_seed(self, e, n):
        return ((round(e * 100) * 73856093) ^ (round(n * 100) * 19349663)) & 0xFFFFFFFF

    def compose(self):
        size = BLOCK + 2 * PAD
        rgb, water, trees = ground(self.x, self.y, size, size, scale=self.s)
        draw_decks(self.x, self.y, rgb, water, self.s)
        self.image = rgb.copy()
        self.shadows()
        self.buildings()
        if trees:
            # Municipal inventory positions are absolute. Skip misplaced trunks
            # in the carriageway and keep the random crown stable across blocks.
            keep = []
            # Multiple planting records can share a location. Give it one crown.
            planted = set()
            for u, v, dbh in sorted(trees, key=lambda t: -t[2]):
                slot = (round(u / 5), round(v / 5))
                if slot in planted:
                    continue
                planted.add(slot)
                i, j = round((u - self.x) * self.s), round((v - self.y) * self.s)
                if not (0 <= i < self.w and 0 <= j < self.h):
                    continue
                if water[j, i] or tuple(rgb[j, i]) in {ASPHALT, RED}:
                    continue
                keep.append([u, v, dbh])
            if keep:
                en = (np.array(keep)[:, :2] - B) @ np.linalg.inv(A.T)
                self.data["trees"] = [[*p, r[2]] for p, r in zip(en, keep)]
                self.road_area = Polygon()
                self.foliage()
        self.ink()
        water = water.copy()
        water[(self.kind != GROUND) | np.any(rgb != WATER, axis=2)] = 0
        glass = cv2.resize(
            (self.kind == WINDOW).astype("uint8") * 255,
            (size, size),
            interpolation=cv2.INTER_AREA,
        )
        gate = inside(self.x + PAD, self.y + PAD, BLOCK)
        clip = np.s_[
            PAD * self.s : (BLOCK + PAD) * self.s, PAD * self.s : (BLOCK + PAD) * self.s
        ]
        img = cv2.resize(self.image[clip], (BLOCK, BLOCK), interpolation=cv2.INTER_AREA)
        img[gate == 0] = FOG
        depth = self.height[clip][2 * self.s :: 4 * self.s, 2 * self.s :: 4 * self.s]
        depth = np.minimum(np.rint(depth), 255).astype("uint8") * gate[::4, ::4]
        bay = (
            cv2.resize(
                water[clip], (BLOCK // 4, BLOCK // 4), interpolation=cv2.INTER_AREA
            )
            * gate[::4, ::4]
        )
        bay[depth > 0] = 0
        return (
            img,
            depth,
            bay,
            panes((glass >= 184).astype("uint8"), self.x + PAD, self.y + PAD, depth),
        )


def save(path, pixels, options=()):
    if not cv2.imwrite(str(path), pixels, options):
        raise OSError(path)


def part(coords):
    x, y = coords
    img, depth, bay, windows = Scene(x, y).compose()
    # Keep only lossless z0 and the small masks for pyramid construction.
    save(TMP / f"{x}_{y}.png", img[:, :, ::-1], [cv2.IMWRITE_PNG_COMPRESSION, 1])
    np.savez(
        TMP / f"{x}_{y}.npz",
        depth=depth,
        bay=bay,
        windows=np.array(windows, dtype="i").reshape(-1, 6),
    )
    return coords, len(windows)


def metadata():
    manifest = {
        **MAP,
        "levels": [
            {**level, "path": level["path"].replace("map/", "lidar/")}
            for level in MAP["levels"]
        ],
        "note": "Illustrated San Francisco from USGS 3DEP and DataSF. Parallel oblique projection with ground relief flattened.",
    }
    masks = {
        "occlusion": {
            "path": "lidar/occlusion.png",
            "scale": 4,
            "kPxPerMetre": K,
            "units": "metres above ground, 1 per grey level, 0 = open ground, clamped at 255",
            "source": "USGS 3DEP San Francisco 2023, visible surfaces in the illustration",
            "use": "Sample the visible building height at floor(x / 4), floor(y / 4).",
        },
        "water": {
            "path": "lidar/water.png",
            "scale": 4,
            "units": "255 is open water, 0 is land, intermediate values are the shore",
            "use": "Sample at floor(x / 4), floor(y / 4) and divide by 255.",
            "colour": f"RGB{WATER}",
        },
    }
    for name, value in dict(manifest=manifest, extent=EXTENT, **masks).items():
        (OUT / f"{name}.json").write_text(json.dumps(value, indent=2) + "\n")
    occ = np.zeros(((HEIGHT + 3) // 4, (WIDTH + 3) // 4), "uint8")
    water = np.zeros_like(occ)
    lights = [CLOCK]
    for x, y in sorted(blocks()):
        with np.load(TMP / f"{x}_{y}.npz") as f:
            for target, key in [(occ, "depth"), (water, "bay")]:
                dest = target[y // 4 : (y + BLOCK) // 4, x // 4 : (x + BLOCK) // 4]
                dest[:] = f[key][: dest.shape[0], : dest.shape[1]]
            lights.extend(f["windows"].tolist())
    for name, data in [("water", water), ("occlusion", occ)]:
        save(OUT / f"{name}.png", data, [cv2.IMWRITE_PNG_COMPRESSION, 9])
    header = json.dumps({"width": WIDTH, "height": HEIGHT})
    batches = [
        json.dumps(lights[i : i + 12], separators=(",", ":"))[1:-1]
        for i in range(0, len(lights), 12)
    ]
    (OUT / "windows.json").write_text(
        header[:-1] + ', "panes":[\n' + ",\n".join(batches) + "\n]}\n"
    )
    print(
        "panes",
        len(lights),
        "water",
        np.count_nonzero(water),
        "occlusion",
        np.count_nonzero(occ),
    )


def pyramid():
    OUT.mkdir(exist_ok=True)
    for z in range(3):
        (OUT / f"z{z}").mkdir(exist_ok=True)
    live = set(blocks())
    for y in range(0, HEIGHT, BLOCK * 2):
        for x in range(0, WIDTH, BLOCK * 2):
            area = np.full((BLOCK * 2, BLOCK * 2, 3), FOG[::-1], "uint8")
            for dy in (0, BLOCK):
                for dx in (0, BLOCK):
                    if (x + dx, y + dy) in live:
                        area[dy : dy + BLOCK, dx : dx + BLOCK] = cv2.imread(
                            str(TMP / f"{x + dx}_{y + dy}.png")
                        )
            for z in range(3):
                scale = 2**z
                img = (
                    area
                    if not z
                    else cv2.resize(
                        area,
                        None,
                        fx=1 / scale,
                        fy=1 / scale,
                        interpolation=cv2.INTER_AREA,
                    )
                )
                h = min(round(HEIGHT / scale) - y // scale, img.shape[0])
                w = min(round(WIDTH / scale) - x // scale, img.shape[1])
                for j in range(0, h, TILE):
                    for i in range(0, w, TILE):
                        tile = img[j : min(j + TILE, h), i : min(i + TILE, w)]
                        save(
                            OUT
                            / f"z{z}"
                            / f"{(x // scale + i) // TILE}_{(y // scale + j) // TILE}.jpg",
                            tile,
                            [
                                cv2.IMWRITE_JPEG_QUALITY,
                                82,
                                cv2.IMWRITE_JPEG_OPTIMIZE,
                                1,
                            ],
                        )
    metadata()


if __name__ == "__main__":
    import sys

    if "--pack" not in sys.argv:
        jobs = blocks()
        print(len(jobs), "blocks")
        with ProcessPoolExecutor(3) as pool:
            for i, item in enumerate(pool.map(part, jobs)):
                print(i, item, flush=True)
    pyramid()
