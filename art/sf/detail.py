"""Full-resolution north-up terrain tiles. Reuse the corridor's facade and roof shaders."""

import argparse
import json
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache

import cv2 as cv
import downtown
import numpy as np
import yard
from blocks_data import BLOCKS, HEIGHT, PAD, SIDE, WIDTH, S
from fringe import MARIN_CELLS, bluffs
from gardens import gardens, grove, roof_color
from geometry import INPUT, OUT, ROOT, height
from highways import draw_decks
from parking import lot
from recreation import draw_recreation
from reservoirs import draw_reservoirs
from streets import draw_streets
from waterfront import is_plaza_tree, waterfront

sys.path.insert(0, str(ROOT / "art/pilot"))
from illustration import IllustratedScene
from salesforce import tree

cv.setNumThreads(1)
AA = cv.LINE_AA
PPM = 5.85
KZ = 3.9
SIZE = SIDE + 2 * PAD
WHITE = (255, 251, 226)
PAVE = (231, 216, 188)
INK = (81, 97, 104)


def poly(img, p, c):
    cv.fillPoly(img, [p], c, AA)


def stroke(img, p, c, w=1, closed=False):
    cv.polylines(img, [p], closed, c, w, AA)


@lru_cache(maxsize=192)
def crown(index, r):
    im = np.zeros((64, 64, 3), "uint8")
    tree(im, 16, 16, r / 2, np.random.default_rng(index))
    return im, cv.inRange(im, (2, 2, 2), (255, 255, 255))


def relief(x, y, marin=False):
    # Sample the local slope on a coarse mesh, then shade the drawn surfaces.
    pad = 192 if marin else 0
    j, i = np.mgrid[-pad : SIZE + pad : 16, -pad : SIZE + pad : 16].astype("f")
    u, v = (i + x) / S, (j + y) / S
    h = height(u, v)
    for _ in range(4):
        h = height(u, v + 0.125 * h)
    if marin:
        # Steep terrain exposes the derivative steps of the shared height
        # grid. Smooth over the same padded neighbourhood in adjoining tiles.
        h = cv.GaussianBlur(h, (21, 21), 3.8)[12:-12, 12:-12]
    dy, dx = np.gradient(h)
    light = np.clip((dx * 0.85 + dy * 0.47) * 4, -2.4, 2.4)
    shade = light * 0.052 - h * 0.00014
    return cv.resize(shade, (SIZE, SIZE), interpolation=cv.INTER_LINEAR)


class CityBlock(IllustratedScene):
    def __init__(self, col, row):
        self.x, self.y = col * SIDE - PAD, row * SIDE - PAD
        self.origin = np.int32([self.x, self.y])
        self.s = 1
        self.w = self.h = SIZE
        self.ppm = PPM
        self.kz = KZ
        self.matrix = np.diag([PPM, PPM])
        self.center = np.zeros(2)
        self.image = np.empty((SIZE, SIZE, 3), np.uint8)
        self.height = np.zeros((SIZE, SIZE), "f")
        self.kind = np.zeros((SIZE, SIZE), np.uint8)
        self.items = json.loads((BLOCKS / f"{col}_{row}.json").read_bytes())
        if self.items.get("caltrain_yard"):
            # Neither plant exclusion zones nor building facades apply to barriers.
            self.items["building"] = [
                row
                for row in self.items.get("building", [])
                if not yard.is_rail_structure(row[2])
            ]
        self.marin = (col, row) in MARIN_CELLS
        self.data = {"solids": []}
        self.lawn = np.zeros_like(self.kind)
        self.reserved = np.zeros_like(self.kind)
        self.trees = []
        self.water = np.zeros_like(self.kind)

    def records(self, k):
        for p, *attrs in self.items.get(k, []):
            yield (np.int32(p) - self.origin, *attrs)

    def residential(self, ground_y, cutoff):
        return True

    def roof_sample(self, u, v):
        return roof_color(u, v)

    def roof_finish(self, tile, show, dist, x, y, x0, y0, w, h, z, g):
        super().roof_finish(tile, show, dist, x, y, x0, y0, w, h, z, g)
        if min(w, h) < 34 or g < 0:
            return
        # Chimneys, skylights and pairs of ventilation fans. Index them on the
        # unclipped footprint to keep the machinery stationary across seams.
        large = min(w, h) > 94
        hw, hh = (14, 9) if large else (4, 4)
        for cy in range(y0 + 15 + g % 19, y0 + h - hh, 129 if large else 84):
            for cx in range(x0 + 14 + g % 21, x0 + w - hw, 164 if large else 69):
                i, j = cx - x, cy - y
                if (
                    i < hw
                    or j < hh
                    or i + hw + 6 >= tile.shape[1]
                    or j + hh + 5 >= tile.shape[0]
                ):
                    continue
                if dist[j, i] * PPM < hw + 1:
                    continue
                area = tile[j - hh : j + hh + 5, i - hw : i + hw + 6]
                old = area.copy()
                cv.rectangle(
                    area, (4, 4), (2 * hw + 4, 2 * hh + 3), (124, 130, 130), -1
                )
                cv.rectangle(area, (0, 0), (2 * hw, 2 * hh), (84, 97, 103), -1)
                cv.rectangle(
                    area, (1, 1), (2 * hw - 1, 2 * hh - 2), (253, 248, 226), -1
                )
                if large:
                    for dx in (7, 20):
                        cv.circle(area, (dx, 8), 5, (91, 112, 123), -1, AA)
                        cv.circle(area, (dx, 8), 3, (164, 181, 182), 1, AA)
                        cv.line(area, (dx - 3, 8), (dx + 3, 8), (216, 221, 208), 1, AA)
                else:
                    cv.rectangle(area, (2, 2), (6, 5), (138, 151, 155), -1)
                keep = show[j - hh : j + hh + 5, i - hw : i + hw + 6]
                area[~keep] = old[~keep]

    def base(self):
        img = self.image
        img[:] = PAVE
        if not self.items.get("solid"):
            self.water[:] = 255
            for (p,) in self.records("coast"):
                poly(self.water, p, 0)
                stroke(img, p, INK, 9, True)
                stroke(img, p, WHITE, 4, True)
        for name in (
            "park",
            "golf_course",
            "cemetery",
            "grass",
            "garden",
            "wood",
            "scrub",
            "water",
            "islands",
        ):
            for p, *_ in self.records(name):
                if name == "water":
                    poly(self.water, p, 255)
                    poly(self.lawn, p, 0)
                else:
                    if name == "islands":
                        poly(self.water, p, 0)
                    poly(self.lawn, p, 255)
                    poly(img, p, (161, 190, 118) if name == "park" else (150, 181, 107))

        if self.water.any():
            sea = np.full_like(img, (137, 188, 197))
            for j in range(self.y // 52, (self.y + SIZE) // 52 + 1):
                for i in range(self.x // 114 - 1, (self.x + SIZE) // 114 + 1):
                    u = 114 * i - self.x + (j * 37) % 114
                    v = 52 * j - self.y + (i * 47 + j * 61) % 27
                    cv.ellipse(
                        sea, (u, v), (21, 4), 0, 185, 348, (189, 218, 216), 2, AA
                    )
            cv.GaussianBlur(sea, (9, 9), 2, dst=sea)
            cv.copyTo(sea, self.water, img)
        gardens(self)
        if self.marin:
            bluffs(self)
        for key in ("beach", "sand", "pier", "parking"):
            for p, *_ in self.records(key):
                if key == "pier" and not np.array_equal(p[0], p[-1]):
                    stroke(img, p, INK, 25)
                    stroke(img, p, (207, 193, 162), 21)
                    continue
                if key == "parking":
                    lot(self, p)
                else:
                    poly(img, p, (216, 200, 177) if key == "pier" else (246, 224, 177))
                poly(self.lawn, p, 0)
                poly(self.reserved, p, 255)
        # Fine paving grid, aligned even when a tile begins inside a plaza.
        for lines, start in ((img, self.y), (img.transpose(1, 0, 2), self.x)):
            for line in lines[-start % 18 :: 18]:
                keep = np.all(line == PAVE, axis=1)
                line[keep] = (222, 207, 180)

    def roads(self):
        yard.ground(self)
        draw_recreation(self)
        draw_streets(self)
        yard.tracks(self)
        draw_reservoirs(self)

    def plant(self):
        grove(self)
        self.trees.extend(
            (int(p[0, 0]), int(p[0, 1]), r) for p, r in self.records("trees")
        )
        for x, y, r in sorted(self.trees, key=lambda t: t[1]):
            if not (32 <= x < SIZE - 32 and 32 <= y < SIZE - 32):
                continue
            if self.reserved[y, x] or self.water[y, x]:
                continue
            if is_plaza_tree(x + self.x, y + self.y):
                continue
            roi = self.image[y - 28 : y + 28, x - 28 : x + 38]
            mask = np.zeros(roi.shape[:2], "uint8")
            cv.ellipse(mask, (35, 33), (r, r * 2 // 3), 16, 0, 360, 255, -1, AA)
            cv.copyTo(cv.multiply(roi, (0.74, 0.78, 0.81, 1)), mask, roi)
            cv.line(self.image, (x, y + 1), (x, y - r), (99, 87, 68), 4, AA)
            t, alpha = crown((self.x + x + 17 * (self.y + y)) % 9, r)
            cy = y - r
            if 32 <= cy < SIZE - 32:
                cv.copyTo(t, alpha, self.image[cy - 32 : cy + 32, x - 32 : x + 32])

    def structures(self, exclude):
        solids = self.data["solids"]
        for p, z, g, holes in self.records("building"):
            if exclude:
                mean = tuple((p.mean(axis=0) + self.origin).tolist())
                if any(cv.pointPolygonTest(q, mean, False) >= 0 for q in exclude):
                    continue
            rings = [(p / PPM).tolist()] + [
                ((np.int32(h) - self.origin) / PPM).tolist() for h in holes
            ]
            solids.append((g, z, rings))
        if not solids:
            return
        self.shadows()
        for g, z, rings in sorted(solids, key=lambda q: -q[1]):
            for r in rings:
                for a, b in zip(r, r[1:] + r[:1], strict=True):
                    self.wall(a, b, z, g, True)
            self.roof(rings, z, g, True)
        self.ink()

    def paint(self):
        self.base()
        self.roads()
        self.plant()
        waterfront(self)
        # I-280 returns to grade at King beside the Caltrain terminal.
        # Keep this stretch behind the roofs on its eastern frontage.
        terminal = bool(self.items.get("caltrain_yard"))
        if terminal:
            draw_decks(self, ground=True)
        self.structures(downtown.exclusions())
        draw_decks(self, ground=False if terminal else None)
        downtown.draw(self.image, self.x, self.y)
        shade = relief(self.x, self.y, self.marin)
        if self.marin:
            shade[self.water > 0] = 0
        self.image[:] = np.clip(self.image * (1 + shade[:, :, None]), 0, 255)
        return self.image[PAD : PAD + SIDE, PAD : PAD + SIDE]


def tile(cell):
    col, row = cell
    img = CityBlock(col, row).paint()
    cropped = img[: min(SIDE, HEIGHT - row * SIDE), : min(SIDE, WIDTH - col * SIDE)]
    dst = OUT / "z6" / f"{col}_{row}.webp"
    if not cv.imwrite(str(dst), cropped[:, :, ::-1], [cv.IMWRITE_WEBP_QUALITY, 85]):
        raise OSError(dst)
    return dst.stat().st_size


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("cells", nargs="*")
    parser.add_argument("--jobs", type=int, default=8)
    args = parser.parse_args()
    (OUT / "z6").mkdir(exist_ok=True)
    cells = (
        [tuple(map(int, k.split("_"))) for k in args.cells]
        if args.cells
        else json.loads((INPUT / "cells.json").read_bytes())
    )
    start = time.time()
    total = 0
    with ProcessPoolExecutor(args.jobs) as pool:
        for i, size in enumerate(pool.map(tile, cells), 1):
            total += size
            if i % 100 == 0 or i == len(cells):
                print(i, total, round(time.time() - start, 1), flush=True)


if __name__ == "__main__":
    main()
