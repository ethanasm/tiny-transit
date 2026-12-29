"""City blocks painted from the aerial surveys, in the manner of the Market Street map.

Roofs, yards, parks and lots come from the photographs. Streets stay drawn, so
that live vehicles read clearly and no photographed car sits under them.
"""

import argparse
import json
import time
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache

import cv2
import downtown
import numpy as np
from blocks_data import HEIGHT, MARKET, WIDTH
from detail import KZ, PAD, SIDE, SIZE, CityBlock, relief
from gardens import STRIDE, survey
from geometry import INPUT, OUT
from highways import draw_decks
from illustration import CONCRETE, MASONRY, PAINTED, SIDEWALK
from photo import BAY, CELL, LEANS, crop, flat, photo, surface
from render import GROUND, TREE
from streets import ASPHALT, stroke
from surfaces import GREENS, crown, grade, noise, spread, tone
from tile_lidar import lift
from waterfront import is_plaza_tree, waterfront

HALF = 2 * CELL
WALL = 65535


@lru_cache(maxsize=1)
def measured():
    with np.load(LEANS) as data:
        return {
            tuple(k): (lean, look)
            for k, lean, look in zip(
                data["keys"].tolist(),
                data["leans"],
                data["looks"].tolist(),
                strict=True,
            )
        }


def sharpen(rgb, amount=0.7, sigma=2.4):
    """Offset the softness of a photograph enlarged about three times."""
    rgb = rgb.astype("f")
    return np.clip(rgb + amount * (rgb - cv2.GaussianBlur(rgb, (0, 0), sigma)), 0, 255)


def calm(rgb):
    """Hold back the yellow of late spring."""
    rgb = tone(rgb)
    luma = (rgb @ np.float32([0.3, 0.59, 0.11]))[..., None]
    gold = np.clip((rgb[..., 1] - rgb[..., 2] - 14) / 40, 0, 1)
    gold *= rgb[..., 0] > rgb[..., 1] - 2
    return luma + (1 - 0.5 * gold[..., None]) * (rgb - luma)


# West of the Great Highway, then of the bluffs at Fort Funston.
OCEAN_BEACH = SIDE * np.float64(
    [
        [5, 28.5], [6.5, 28.5], [7.35, 31], [7.75, 36.1], [8.55, 41.8], [9.35, 46.9],
        [9.72, 50], [9.95, 54], [10.1, 55.5], [10.9, 58.6], [11.4, 61], [12.1, 63.2],
        [12.95, 67.5], [5, 67.5],
    ]
)  # fmt: skip


# The Golden Gate deck, extended over both of its approaches.
GATE_ROAD = np.vstack(
    [
        [[25950, 15400], [25500, 15150], [25200, 14850]],
        downtown.GATE,
        [downtown.GATE[1] + 0.3 * (downtown.GATE[1] - downtown.GATE[0])],
    ]
)


@lru_cache(maxsize=1)
def bay_mask():
    return np.load(BAY, mmap_mode="r")


class SurveyBlock(CityBlock):
    def __init__(self, col, row):
        super().__init__(col, row)
        self.looks = {}
        self.leans = {}
        self.tones = {}
        self.built = np.zeros((SIZE, SIZE), "uint8")
        self.cover()

    # The photograph

    def cover(self):
        """Which roof each half metre of the photograph shows."""
        rows = self.items.get("building", [])
        table = measured()
        corner = np.array([[0, 0], [SIZE, 0], [0, SIZE], [SIZE, SIZE]]) + self.origin
        reach = [flat(corner)]
        shapes = []
        for p, z, g, holes in rows:
            lean, look = table[g, p[0][0], p[0][1]]
            self.leans[g, z] = lean
            self.looks[g] = look
            rings = [flat(np.array(r)) for r in (p, *holes) if len(r) > 2]
            shapes.append((z, rings, lean))
            reach.append(rings[0])
        reach = np.vstack(reach)
        self.low = np.floor(reach.min(axis=0)) - 30
        w, h = np.ceil((reach.max(axis=0) + 30 - self.low) / HALF).astype(int)
        self.seen = np.zeros((h, w), "uint16")
        self.top = np.zeros(65536, "f")
        self.top[WALL] = -99

        def path(ring):
            return np.rint((ring - self.low) / HALF - 0.5).astype("i")

        for i in sorted(range(len(shapes)), key=lambda i: shapes[i][0]):
            z, rings, lean = shapes[i]
            self.top[i + 1] = z
            if np.hypot(*lean) > 0.7:
                ring = rings[0]
                for a, b in zip(ring, np.roll(ring, -1, axis=0), strict=True):
                    quad = path(np.array([a, b, b + lean, a + lean]))
                    cv2.fillConvexPoly(self.seen, cv2.convexHull(quad), WALL)
            cv2.fillPoly(self.seen, [path(r + lean) for r in rings], i + 1)
        for i, (z, rings, lean) in enumerate(shapes):
            self.tones[rows[i][2], z] = i + 1, path(rings[0] + lean)

    def tone(self, g, z):
        """One colour for a whole roof, the same in every tile that shows it."""
        found = self.tones[g, z]
        if len(found) == 2:
            i, ring = found
            x, y, w, h = cv2.boundingRect(ring)
            part = (crop(self.seen, x, y, x + w, y + h) == i).astype("uint8")
            part = cv2.erode(part, np.ones((3, 3), "uint8"))
            v, u = np.nonzero(part)
            step = max(1, len(v) // 4000)
            spot = np.stack([u[::step] + x, v[::step] + y], axis=1) + 0.5
            c, r = np.floor((spot * HALF + self.low) / CELL).astype(int).T
            found = (None,)
            if len(v) > 40:
                c0, r0 = c.min(), r.min()
                rgb = crop(photo(), c0, r0, c.max() + 1, r.max() + 1)[r - r0, c - c0]
                found = (np.median(calm(rgb[None].astype("f"))[0], axis=0),)
            self.tones[g, z] = found
        return found[0]

    def view(self, x, y, w, h, z=0, lean=(0, 0)):
        """Photograph and visible roof for a window of this block at one height."""
        corner = np.float32([[0, 0], [w, 0], [0, h]])
        spot = flat(corner + 0.5 + self.origin + [x, y + KZ * z]) + lean
        return self.warp(np.float32([[0, 0], [w, 0], [0, h]]), spot, w, h)

    def warp(self, corner, spot, w, h):
        px = spot / CELL - 0.5
        ends = np.vstack([px, px[1] + px[2] - px[0]])
        c0, r0 = np.floor(ends.min(axis=0)).astype(int) - 3
        c1, r1 = np.ceil(ends.max(axis=0)).astype(int) + 4
        m = cv2.getAffineTransform(corner, np.float32(px - [c0, r0]))
        inv = cv2.WARP_INVERSE_MAP
        edge = cv2.BORDER_REPLICATE
        rgb = cv2.warpAffine(
            crop(photo(), c0, r0, c1, r1),
            m,
            (w, h),
            flags=inv | cv2.INTER_CUBIC,
            borderMode=edge,
        )
        half = np.float32((spot - self.low) / HALF - 0.5)
        m = cv2.getAffineTransform(corner, half)
        seen = cv2.warpAffine(
            self.seen, m, (w, h), flags=inv | cv2.INTER_NEAREST, borderMode=edge
        )
        return sharpen(rgb), seen

    def ground(self):
        """The photograph across the whole block, following the terrain."""
        spot = surface(self.x, self.y, SIZE, SIZE)
        c0, r0 = np.floor(spot.min(axis=(0, 1)) / CELL).astype(int) - 3
        c1, r1 = np.ceil(spot.max(axis=(0, 1)) / CELL).astype(int) + 4
        near = np.float32(spot / CELL - 0.5 - [c0, r0])
        rgb = cv2.remap(
            crop(photo(), c0, r0, c1, r1), near[..., 0], near[..., 1], cv2.INTER_CUBIC
        )
        half = np.float32((spot - self.low) / HALF - 0.5)
        seen = cv2.remap(self.seen, half[..., 0], half[..., 1], cv2.INTER_NEAREST)
        rgb = sharpen(rgb)
        return rgb, seen

    # Ground

    def basins(self):
        """The bay between the piers, which the shoreline survey counts as land."""
        x, y, n = self.x // STRIDE - 1, self.y // STRIDE - 1, SIZE // STRIDE + 3
        wet = cv2.resize(crop(bay_mask(), x, y, x + n, y + n), None, fx=8, fy=8)
        wet = cv2.GaussianBlur(wet, (0, 0), 3)
        r, c = self.y - y * STRIDE, self.x - x * STRIDE
        docks = np.zeros((SIZE, SIZE), "uint8")
        for p, *_ in self.records("pier"):
            if not np.array_equal(p[0], p[-1]):
                stroke(docks, p, 255, 25)
        self.basin = (wet[r : r + SIZE, c : c + SIZE] > 127) & (docks == 0)
        return self.basin

    def landscape_photo(self):
        piers = [p for p, *_ in self.records("pier")]
        for p in piers:
            if np.array_equal(p[0], p[-1]):
                cv2.fillPoly(self.water, [p], 0)
            else:
                stroke(self.water, p, 0, 21)
        self.water[self.basin] = 255
        drawn = grade(self.image).astype("f") * 0.95
        pale = np.clip((drawn.min(axis=2) - 145) / 30, 0, 1)[..., None]
        grey = drawn.mean(axis=2, keepdims=True) * np.float32([1.0, 0.985, 0.95]) * 0.94
        drawn += pale * (grey - drawn)
        # Darker asphalt than the photographs, so streets still read zoomed out.
        tar = np.clip((150 - drawn.max(axis=2)) / 20, 0, 1)[..., None]
        drawn *= 1 - tar * np.float32([0.27, 0.25, 0.21])
        street = np.zeros((SIZE, SIZE), "uint8")
        for p, w, *_ in self.records("road"):
            stroke(street, p, 255, w + 25)
        for key, w in (("rail", 14), ("track", 14), ("platform", 12)):
            for (p,) in self.records(key):
                stroke(street, p, 255, w)
        for p in piers:
            if not np.array_equal(p[0], p[-1]):
                stroke(street, p, 255, 21)
        rgb, seen = self.ground()
        grit = noise(self.x, self.y, SIZE, SIZE, 1)[..., None]
        rgb = calm(rgb)
        # Wet sand mirrors the sky. Give Ocean Beach one colour along its length.
        sand = np.zeros((SIZE, SIZE), "uint8")
        cv2.fillPoly(sand, [np.rint(OCEAN_BEACH - self.origin).astype("i")], 255)
        if sand.any():
            sand = cv2.GaussianBlur(sand, (0, 0), 6).astype("f")[..., None] / 340
            warm = rgb.mean(axis=2, keepdims=True) * np.float32([1.09, 1.01, 0.9])
            rgb = rgb + sand * (warm - rgb)
        clear = cv2.erode((seen == 0).astype("uint8"), np.ones((7, 7), "uint8")) > 0
        lot = (street == 0) & (self.water == 0)
        luma = rgb.mean(axis=2)
        near, weight = spread(rgb, clear & lot & (luma > 52), 26)
        base = (near + 0.05 * SIDEWALK * 0.9) / (weight + 0.05)[..., None]
        # Ground hidden behind a tower keeps the drawn lawns and paths.
        ground = cv2.GaussianBlur(drawn, (0, 0), 26)
        base = base * np.clip(drawn / np.maximum(ground, 1), 0.6, 1.35)
        # Planting in deep shade has lost its colour. The infrared still sees it.
        dull = np.clip((22 - np.ptp(rgb, axis=2)) / 14, 0, 1) * (self.lawn > 0)
        dull = dull * np.clip((112 - luma) / 30, 0, 1)
        dull = cv2.GaussianBlur(dull.astype("f"), (0, 0), 2)[..., None]
        rgb = rgb + dull * (
            rgb.mean(axis=2, keepdims=True) * np.float32([0.95, 1.12, 0.74]) - rgb
        )
        soft = cv2.GaussianBlur((clear & lot).astype("f"), (0, 0), 1.3)[..., None]
        # Deep shade beside a wall holds no detail. Open it up.
        gloom = np.clip((74 - cv2.GaussianBlur(luma, (0, 0), 2)) / 34, 0, 1)[..., None]
        rgb = rgb + 0.55 * gloom * (base * 0.72 - rgb)
        leafy = np.clip((rgb[..., 1] - rgb[..., 2] - 8) / 30, 0, 1)
        leafy *= np.clip((rgb[..., 1] - rgb[..., 0] + 6) / 10, 0, 1)
        rgb = rgb * (1 + leafy[..., None] * np.float32([0.02, 0.14, 0.08]))
        # The floor of a wood is brown in the photograph. Shade it green.
        canopy, rim, _ = self.canopy()
        wood = cv2.resize(canopy[rim:-rim, rim:-rim], (SIZE, SIZE)).clip(0, 1)[
            ..., None
        ]
        rgb = rgb * (1 + wood * np.float32([-0.16, 0.12, -0.02]))
        yard = rgb * soft + base * (1 - soft) + 2.2 * grit
        # A concrete strip along the kerb hides cars parked at the edge.
        away = cv2.distanceTransform(255 - street, cv2.DIST_L2, 5)
        lawn = np.clip((rgb[..., 1] - rgb[..., 0] - 2) / 8, 0, 1)
        strip = np.clip(1.5 - away / 7, 0, 1) * (1 - cv2.GaussianBlur(lawn, (0, 0), 4))
        yard += strip[..., None] * (SIDEWALK + 2 * grit - yard)
        # The bridge leans in the photograph. Draw the bluffs it covers.
        self.lean = np.zeros((SIZE, SIZE, 1), "f")
        road = GATE_ROAD - self.origin
        if (road.min(axis=0) < SIZE + 400).all() and (road.max(axis=0) > -400).all():
            lean = np.zeros((SIZE, SIZE), "uint8")
            for dx in range(-400, 361, 40):
                line = np.rint(road + [dx, 0]).astype("i")
                cv2.polylines(lean, [line], False, 255, 90)
            lean = cv2.GaussianBlur(lean, (0, 0), 18).astype("f")[..., None] / 255
            self.lean = lean
            # Its shadow falls on the bluff to the south-west.
            shade = cv2.dilate(lean, np.ones((61, 61)))
            shade = cv2.GaussianBlur(shade, (0, 0), 24)[..., None]
            soft = cv2.GaussianBlur(yard.mean(axis=2), (0, 0), 6)[..., None]
            yard *= 1 + shade * (np.clip(104 / np.maximum(soft, 30), 1, 2.1) - 1)
            yard += lean * (drawn * np.float32([0.86, 0.86, 0.8]) + 3 * grit - yard)
        mix = cv2.GaussianBlur(street, (0, 0), 0.8).astype("f")[..., None] / 255
        out = yard * (1 - mix) + (drawn + 1.5 * grit) * mix
        self.water[street > 0] = 0
        wet = self.water > 0
        out[wet] = self.image[wet]
        self.image[:] = np.clip(out, 0, 255).astype("uint8")
        self.photo_ground = rgb
        self.street = street

    # Buildings

    shadow_tint = (0.36, 0.34, 0.28)

    def style(self, g, z):
        if g >= MARKET:
            return super().style(g - MARKET, z)
        year, home, use = self.looks[g]
        n = g // 7919 if g % 7919 == 17 else g
        if z < 16 and (home or not use):
            return "house", PAINTED[(n * 7) % 10], n % 9973
        if z > 45 and (year >= 1958 or not year):
            kind, base = "glass", CONCRETE[n % 5]
        elif year >= 1995 and z > 16:
            kind, base = "modern", CONCRETE[n % 5]
        elif 1945 <= year < 1995:
            kind, base = "ribbon", CONCRETE[n % 5]
        else:
            kind, base = "masonry", MASONRY[(n * 5) % 8]
        return kind, base, n % 9973

    def roof_finish(self, tile, show, dist, x, y, x0, y0, w, h, z, g):
        rows, cols = show.shape
        rgb, seen = self.view(x, y, cols, rows, z, self.leans[g, z])
        # Any roof at this height will do: leftover slivers share a level.
        real = (abs(self.top[seen] - z) < 1.6).astype("uint8")
        real = cv2.erode(real, np.ones((3, 3), "uint8")) > 0
        rgb = calm(rgb)
        good = real & show
        count = good.sum()
        if count > 40:
            plain = self.tone(g, z)
            if plain is None:
                plain = np.median(rgb[good][:: max(1, count // 4000)], axis=0)
            soft = cv2.GaussianBlur(real.astype("f"), (0, 0), 1.0)[..., None]
        else:
            plain = np.float32(
                [[176, 174, 168], [150, 149, 146], [198, 196, 190]][g % 3]
            )
            soft = 0
        grit = noise(self.x + x, self.y + y, cols, rows, 1)[..., None]
        color = rgb * soft + plain * (1 - soft)
        if self.lean.any():
            # Fort Point lies under the bridge in the photograph.
            under = crop(self.lean, x, y, x + cols, y + rows)
            color += under * (np.float32([150, 124, 106]) - color)
        # A step on a tower often lies in the shadow of the level above.
        # Tar roofs photograph almost black. Keep both readable.
        tone_ = float(plain.mean())
        least = 88 if z > 25 else 66
        if tone_ < least:
            pull = 1 - tone_ / least
            grey = color.mean(axis=2, keepdims=True)
            color = (color + pull * (grey - color)) * min(least / max(tone_, 12), 2.5)
            plain = np.float32([least, least, least - 1])
        # A gap beside the roof or a neighbour's shadow, not roofing.
        dim = cv2.GaussianBlur(color.mean(axis=2), (0, 0), 1.5) / max(plain.mean(), 1)
        gap = np.clip((0.55 - dim) / 0.15, 0, 1)[..., None]
        color = color + gap * (plain * 0.8 - color)
        tile[show] = np.clip(color * (1 + 0.018 * grit), 0, 255)[show]
        rim = show & (dist < 0.36)
        tile[rim] = np.clip(tile[rim] * 0.55 + np.float32([92, 91, 88]), 0, 255)
        inner = show & (dist >= 0.36) & (dist < 0.7)
        tile[inner] = tile[inner] * 0.82

    # Trees

    def canopy(self):
        """Dark, leafy cover from the infrared survey, with a margin."""
        rim = 24
        n = SIZE // STRIDE + 2 * rim
        src = crop(
            survey(),
            self.x // STRIDE - rim,
            self.y // STRIDE - rim,
            self.x // STRIDE - rim + n,
            self.y // STRIDE - rim + n,
        ).astype("f")
        red, green, _, nir = cv2.split(src)
        mean = cv2.blur(green, (7, 7))
        rough = np.sqrt(np.maximum(cv2.blur(green * green, (7, 7)) - mean**2, 0))
        leafy = np.clip(((nir - red) / (nir + red + 16) - 0.1) * 6, 0, 1)
        dark = np.clip((128 - green) / 40, 0, 1)
        canopy = cv2.GaussianBlur(leafy * dark, (0, 0), 0.9)
        # A lawn is as leafy as a wood, but smooth.
        return canopy * np.clip(rough - 2.6, 0, 1), rim, n

    def crowns(self):
        canopy, rim, n = self.canopy()
        # Noise separates equal peaks inside a dense stand.
        canopy = canopy + 0.03 * noise(
            self.x // STRIDE - rim, self.y // STRIDE - rim, n, n, 1
        )
        wide = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        peak = (canopy >= cv2.dilate(canopy, wide)) & (canopy > 0.24)
        spread_ = cv2.distanceTransform((canopy > 0.22).astype("uint8"), cv2.DIST_L2, 5)
        for j, i in zip(*np.nonzero(peak), strict=True):
            r = float(np.clip(spread_[j, i] * 1.37 + 0.6, 1.5, 4.2))
            yield (i - rim) * STRIDE + 4, (j - rim) * STRIDE + 4, r

    def plant(self):
        found = [(x, y, r) for x, y, r in self.crowns()]
        spots = np.array([f[:2] for f in found]).reshape(-1, 2)
        listed = [(*map(int, p[0]), r) for p, r in self.records("trees")]
        for x, y, r in [*self.trees, *listed]:
            if len(spots) and np.hypot(*(spots - (x, y)).T).min() < 24:
                continue
            found.append((x, y, r / 7.5))
        blocked = np.zeros((SIZE, SIZE), "uint8")
        for p, *_ in self.records("building"):
            cv2.fillPoly(blocked, [p], 1)
        for p, w, *_ in self.records("road"):
            stroke(blocked, p, 1, w - 6)
        for key in ("rail", "track"):
            for (p,) in self.records(key):
                stroke(blocked, p, 1, 18)
        # A watered pitch looks like leaves to the infrared band.
        for p, kind, *_ in self.records("rec_ground"):
            if kind in ("pitch", "track"):
                cv2.fillPoly(blocked, [p], 1)
        for x, y, reach in sorted(found, key=lambda t: (t[1], t[0])):
            inside = 0 <= x < SIZE and 0 <= y < SIZE
            if inside and (blocked[y, x] or self.water[y, x]):
                continue
            if is_plaza_tree(x + self.x, y + self.y):
                continue
            self.tree(x, y, reach)

    def tree(self, x, y, reach):
        rng = np.random.default_rng(
            ((x + self.x) * 73856093) ^ ((y + self.y) * 19349663) & 0xFFFFFFFF
        )
        reach *= rng.uniform(0.94, 1.08)
        tall = min(2.4 * reach, 13)
        rgb, alpha = crown(2 * reach * self.ppm, rng)
        if 4 <= x < SIZE - 4 and 4 <= y < SIZE - 4:
            # Real foliage colour, held near the green of the drawn crowns.
            leaf = self.photo_ground[y - 4 : y + 5, x - 4 : x + 5].mean(axis=(0, 1))
            tint = np.clip(
                leaf / leaf.mean() / (GREENS.mean(axis=0) / GREENS.mean()), 0.8, 1.25
            )
            rgb = rgb * (0.65 + 0.35 * tint) * np.float32([0.93, 1.07, 0.93])
        m = len(rgb)
        r = round(reach * self.ppm)
        left, top = x - m // 2, round(y - KZ * max(tall - reach, 1.0)) - m // 2
        a, b = max(0, min(left, x - r)), max(0, min(top, y - r))
        right, bottom = (
            min(SIZE, max(left + m, x + 3 * r)),
            min(SIZE, max(top + m, y + 2 * r)),
        )
        if a >= right or b >= bottom:
            return
        area = np.s_[b:bottom, a:right]
        kind, z, target = self.kind[area], self.height[area], self.image[area]
        shade = np.zeros(kind.shape, "f")
        cv2.ellipse(
            shade,
            (x + round(0.45 * r) - a, y + round(0.05 * r) - b),
            (round(1.0 * r), round(0.6 * r)),
            14,
            0,
            360,
            1,
            -1,
        )
        shade = cv2.GaussianBlur(shade, (0, 0), 1.5) * (kind == GROUND)
        target[:] = target * (1 - shade[..., None] * np.float32([0.34, 0.32, 0.27]))
        u0, v0 = max(left, a), max(top, b)
        u1, v1 = min(left + m, right), min(top + m, bottom)
        if u0 >= u1 or v0 >= v1:
            return
        from_ = np.s_[v0 - top : v1 - top, u0 - left : u1 - left]
        to = np.s_[v0 - b : v1 - b, u0 - a : u1 - a]
        cut = alpha[from_] * (z[to] < tall * 0.8)
        target[to] = target[to] * (1 - cut[..., None]) + rgb[from_] * cut[..., None]
        kind[to][cut > 0.5] = TREE

    # Assembly

    def tidy(self, draw):
        """Bring hand-drawn landmarks into the survey's colours."""
        before = self.image.copy()
        draw()
        new = (self.image != before).any(axis=2)
        soft = grade(self.image)[new].astype("f")
        # Street overpasses match the streets they carry.
        tar = (self.image[new] == ASPHALT).all(axis=1)
        soft[tar] *= np.float32([0.69, 0.71, 0.75])
        # International orange is the bridge. Keep it.
        pure = self.image[new].astype("f")
        vivid = np.clip((pure[:, 0] - pure[:, 2] - 70) / 60, 0, 0.65)
        vivid *= pure[:, 0] > 1.5 * pure[:, 1]
        self.image[new] = np.rint(soft + vivid[:, None] * (pure - soft))
        # Over the bay too, so a bridge has one brightness from end to end.
        self.water[new] = 0

    def paint(self):
        self.base()
        self.roads()
        self.landscape_photo()
        self.tidy(lambda: waterfront(self))
        terminal = bool(self.items.get("caltrain_yard"))
        if terminal:
            self.tidy(lambda: draw_decks(self, ground=True))
        before = self.image.copy()
        self.structures(downtown.exclusions())
        self.built = np.uint8(255) * (self.image != before).any(axis=2)
        # A shed on piles is lit like any other building.
        self.water[self.height > 0] = 0
        self.plant()
        self.tidy(lambda: draw_decks(self, ground=False if terminal else None))
        self.tidy(lambda: downtown.draw(self.image, self.x, self.y))
        shade = relief(self.x, self.y, self.marin)
        shade[self.water > 0] = 0
        self.image[:] = np.clip(self.image * (1 + shade[:, :, None]), 0, 255)
        # The city is seen from further out than Market Street, and at night
        # under a dark tint, so it needs a little more light.
        light = 255 * (self.image / 255.0) ** 0.86
        wet = self.water[..., None] / 255.0
        self.image[:] = np.rint(light * (1 - wet) + self.image * wet)
        out = lift(self.image, self.water)
        return out[PAD : PAD + SIDE, PAD : PAD + SIDE]


def tile(cell):
    col, row = cell
    img = SurveyBlock(col, row).paint()
    img = img[: min(SIDE, HEIGHT - row * SIDE), : min(SIDE, WIDTH - col * SIDE)]
    path = OUT / "z6" / f"{col}_{row}.webp"
    if not cv2.imwrite(str(path), img[:, :, ::-1], [cv2.IMWRITE_WEBP_QUALITY, 85]):
        raise OSError(path)
    return path.stat().st_size


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cells", nargs="*", help="column_row, every tile by default")
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()
    cells = (
        [tuple(map(int, k.split("_"))) for k in args.cells]
        if args.cells
        else json.loads((INPUT / "cells.json").read_bytes())
    )
    start, total = time.time(), 0
    with ProcessPoolExecutor(args.jobs) as pool:
        for i, size in enumerate(pool.map(tile, cells), 1):
            total += size
            if i % 100 == 0 or i == len(cells):
                print(i, total, round(time.time() - start, 1), flush=True)


if __name__ == "__main__":
    main()
