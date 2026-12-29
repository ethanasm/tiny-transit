"""Corridor buildings, rendered independently of the ground in overlapping blocks."""

import json
from functools import lru_cache

import cv2
import numpy as np
from shapely import STRtree
from shapely.geometry import box

from ferry import landmark
from lidar import BOXES, MAP, TMP, A, B, K
from render import ROOF, WALL, View

cv2.setNumThreads(1)
SCALE = 2
BLOCK = 1024
PAD = 112
WIDTH, HEIGHT = MAP["width"], MAP["height"]


def active(x, y):
    return np.any(
        (x + BLOCK > BOXES[:, 0])
        & (y + BLOCK > BOXES[:, 1])
        & (x < BOXES[:, 2])
        & (y < BOXES[:, 3])
    )


def blocks():
    # Start with the densest area so pilot crops can be inspected during a run.
    return [
        (x, y)
        for y in reversed(range(0, HEIGHT, BLOCK))
        for x in range(0, WIDTH, BLOCK)
        if active(x, y)
    ]


def bounds(points, base, top):
    pixels = np.asarray(points) @ A.T + B
    x, y = pixels.min(axis=0)
    u, v = pixels.max(axis=0)
    shift = MAP["pxPerMetre"] * top
    return box(
        x - 3, y - K * top - 3, u + shift * 0.26 + 3, v - K * base + shift * 0.18 + 3
    )


@lru_cache(maxsize=1)
def catalog():
    scene = json.loads((TMP / "scene.json").read_bytes())
    solids = scene["solids"]
    fittings = scene["equipment"]
    return [
        (solids, STRtree([bounds(r[0], 0, z) for _, z, r in solids])),
        (fittings, STRtree([bounds(r, z, z + rise) for z, rise, r in fittings])),
    ]


class Block(View):
    def __init__(self, x, y):
        self.x = x - PAD
        self.y = y - PAD
        self.s = SCALE
        self.w = self.h = (BLOCK + 2 * PAD) * SCALE
        self.matrix = A * SCALE
        self.center = (B - [self.x, self.y]) * SCALE
        self.ppm = MAP["pxPerMetre"] * SCALE
        self.kz = K * SCALE
        self.image = np.zeros((self.h, self.w, 3), "uint8")
        self.height = np.zeros((self.h, self.w), "f")
        self.kind = np.zeros((self.h, self.w), "uint8")
        region = box(self.x, self.y, x + BLOCK + PAD, y + BLOCK + PAD)
        self.data = {
            name: [items[i] for i in sorted(index.query(region))]
            for name, (items, index) in zip(["solids", "equipment"], catalog())
        }

    def fitting(self, z, rise, points):
        # Only the shadow belongs to the receiving terrace. A raised box can
        # project over a lower roof, but must disappear behind a taller tower.
        base = self.path(points, z)
        cap = self.path(points, z + rise)
        x, y, w, h = cv2.boundingRect(np.vstack([base, cap]))
        a, b = max(0, x - 2), max(0, y - 2)
        right = min(self.w, x + w + int(rise * self.ppm) + 2)
        bottom = min(self.h, y + h + int(rise * self.ppm) + 2)
        if a >= right or b >= bottom:
            return
        top = np.int32(cap - [a, b])
        down = np.int32(base - [a, b])
        target = self.image[b:bottom, a:right]
        depth = self.height[b:bottom, a:right]
        kind = self.kind[b:bottom, a:right]
        mask = np.zeros_like(kind)
        cv2.fillConvexPoly(
            mask, np.int32(down + rise * self.ppm * np.array([0.42, 0.23])), 1
        )
        target[(mask > 0) & (kind == ROOF) & (abs(depth - z) < 0.05)] = [155, 151, 140]
        # Linear interpolation along the projected lower edge gives the height
        # of every sample on a vertical face (the projection is affine).
        rows, cols = np.indices(mask.shape, dtype="f")
        for i in range(4):
            j = (i + 1) % 4
            p, q = down[i], down[j]
            if p[0] == q[0]:
                continue
            mask.fill(0)
            cv2.fillConvexPoly(mask, np.int32([p, q, top[j], top[i]]), 1)
            ground = p[1] + (q[1] - p[1]) * ((cols - p[0]) / (q[0] - p[0]))
            wall = z + np.clip((ground - rows) / self.kz, 0, rise)
            take = (mask > 0) & (depth <= wall)
            depth[take] = wall[take]
            kind[take] = WALL
            target[take] = [112, 114, 115] if i % 2 else [160, 160, 156]
        mask.fill(0)
        cv2.fillConvexPoly(mask, top, 1)
        take = (mask > 0) & (depth <= z + rise + 0.01)
        depth[take] = z + rise
        kind[take] = ROOF
        target[take] = self.fitting_top(a, b, take, z, rise, points)

    def fitting_top(self, a, b, take, z, rise, points):
        return (205, 205, 200)

    def buildings(self):
        for g, z, rings in sorted(
            self.data["solids"], key=lambda r: r[1], reverse=True
        ):
            for ring in rings:
                for a, b in zip(ring, ring[1:] + ring[:1]):
                    self.wall(a, b, z, g, True)
            self.roof(rings, z, g, True)
        for z, rise, points in self.data["equipment"]:
            # The roof photograph already shows the small units.
            sides = np.linalg.norm(np.diff(points[:3], axis=0), axis=1)
            if rise > 1.4 and min(sides) > 2.6:
                self.fitting(z, rise, points)
        landmark(self)
