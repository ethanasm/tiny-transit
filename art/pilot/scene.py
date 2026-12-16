"""Build one padded map block with matching depth, water and window layers."""

import cv2
import numpy as np
from shapely.geometry import Polygon

from blocks import BLOCK, PAD, Block
from city import ASPHALT, RED, WATER, ground
from decks import draw_decks
from lidar import BOXES, A, B
from render import GROUND, WINDOW

cv2.setNumThreads(1)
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

    def landscape(self, rgb, trees):
        self.image = rgb.copy()
        return trees

    def compose(self):
        size = BLOCK + 2 * PAD
        rgb, water, trees = ground(self.x, self.y, size, size, scale=self.s)
        draw_decks(self.x, self.y, rgb, water, self.s)
        trees = self.landscape(rgb, trees)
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
