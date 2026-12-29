"""Drawn streets, water, paths and building shapes of one north-up z6 tile.

surveyed.py paints the aerial survey over this and writes the tiles.
"""

import json
import sys

import cv2 as cv
import numpy as np
import yard
from blocks_data import BLOCKS, PAD, SIDE, S
from fringe import MARIN_CELLS, bluffs
from gardens import gardens
from geometry import ROOT, height
from parking import lot
from recreation import draw_recreation
from reservoirs import draw_reservoirs
from sea import ocean
from streets import draw_streets

sys.path.insert(0, str(ROOT / "art/pilot"))
from illustration import IllustratedScene

cv.setNumThreads(1)
AA = cv.LINE_AA
PPM = 5.85
KZ = 3.9
SIZE = SIDE + 2 * PAD
# Outlines that are not buildings: towers of the Bay Bridge, the gantry crane
# at Hunters Point, and pieces of the bridge deck that the laser survey behind
# the Market Street map took for buildings.
FRAMES = {237735191, 432712476, 2209418} | {
    10**11 + n for n in (2761, 5542, 10342, 10343, 10344, 11862)
}
# The old Francisco Reservoir, mapped as water, has been a park since 2022.
DRAINED = (54619, 17217)
WHITE = (255, 251, 226)
PAVE = (231, 216, 188)
INK = (81, 97, 104)


def poly(img, p, c):
    cv.fillPoly(img, [p], c, AA)


def stroke(img, p, c, w=1, closed=False):
    cv.polylines(img, [p], closed, c, w, AA)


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
        self.water = np.zeros_like(self.kind)
        self.trees = []

    def records(self, k):
        for p, *attrs in self.items.get(k, []):
            yield (np.int32(p) - self.origin, *attrs)

    def basins(self):
        """Open water that the shoreline survey leaves inside the land."""
        return self.water > 255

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
                    if tuple(p[0] + self.origin) == DRAINED:
                        continue
                    poly(self.water, p, 255)
                    poly(self.lawn, p, 0)
                else:
                    if name == "islands":
                        poly(self.water, p, 0)
                    poly(self.lawn, p, 255)
                    poly(img, p, (161, 190, 118) if name == "park" else (150, 181, 107))

        basin = self.basins()
        self.water[basin] = 255
        self.lawn[basin] = 0
        if self.water.any():
            sea = np.empty_like(img)
            sea[:] = np.rint(ocean((np.arange(SIZE) + self.y) / 64))[:, None]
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
        shore = img.copy()
        for key in ("beach", "sand", "pier", "parking"):
            for p, *_ in self.records(key):
                if key == "pier" and not np.array_equal(p[0], p[-1]):
                    stroke(img, p, INK, 25)
                    stroke(img, p, (207, 193, 162), 21)
                    continue
                if key == "parking":
                    lot(self, p)
                else:
                    poly(img, p, (216, 200, 177) if key == "pier" else (208, 193, 166))
                if key == "beach":
                    # The tide line, not the mapped outline, ends a beach.
                    cv.copyTo(shore, self.water, img)
                poly(self.lawn, p, 0)
                poly(self.reserved, p, 255)
        if basin.any():
            img[basin] = sea[basin]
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

    def structures(self, exclude):
        solids = self.data["solids"]
        for p, z, g, holes in self.records("building"):
            if g in FRAMES:
                continue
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
