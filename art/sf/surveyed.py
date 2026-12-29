"""City blocks painted from the aerial surveys, in the manner of the Market Street map.

Roofs, yards, parks and lots come from the photographs. Streets stay drawn, so
that live vehicles read clearly and no photographed car sits under them.
"""

from functools import lru_cache

import cv2
import numpy as np
from detail import KZ, PAD, SIDE, SIZE, CityBlock, relief
from gardens import STRIDE, survey
from illustration import CONCRETE, MASONRY, PAINTED, SIDEWALK
from photo import CELL, LEANS, crop, flat, photo
from render import GROUND, TREE
from streets import stroke
from surfaces import GREENS, crown, grade, noise, spread, tone
from tile_lidar import lift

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


class SurveyBlock(CityBlock):
    def __init__(self, col, row):
        super().__init__(col, row)
        self.looks = {}
        self.leans = {}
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
        rgb = np.zeros((SIZE, SIZE, 3), "f")
        seen = np.zeros((SIZE, SIZE), "uint16")
        # Overlap the patches: sharpening needs a margin to join without a seam.
        step, rim = 146, 12
        for y in range(0, SIZE, step):
            for x in range(0, SIZE, step):
                a, b = self.view(x - rim, y - rim, step + 2 * rim, step + 2 * rim)
                area = np.s_[y : y + step, x : x + step]
                inner = np.s_[rim : rim + step, rim : rim + step]
                rgb[area], seen[area] = a[inner], b[inner]
        return rgb, seen

    # Ground

    def landscape_photo(self):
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
        rgb, seen = self.ground()
        grit = noise(self.x, self.y, SIZE, SIZE, 1)[..., None]
        rgb = calm(rgb)
        clear = cv2.erode((seen == 0).astype("uint8"), np.ones((7, 7), "uint8")) > 0
        lot = (street == 0) & (self.water == 0)
        luma = rgb.mean(axis=2)
        near, weight = spread(rgb, clear & lot & (luma > 52), 26)
        base = (near + 0.05 * SIDEWALK * 0.9) / (weight + 0.05)[..., None]
        soft = cv2.GaussianBlur((clear & lot).astype("f"), (0, 0), 1.3)[..., None]
        # Deep shade beside a wall holds no detail. Open it up.
        gloom = np.clip((74 - cv2.GaussianBlur(luma, (0, 0), 2)) / 34, 0, 1)[..., None]
        rgb = rgb + 0.55 * gloom * (base * 0.72 - rgb)
        leafy = np.clip((rgb[..., 1] - rgb[..., 2] - 8) / 30, 0, 1)
        leafy *= np.clip((rgb[..., 1] - rgb[..., 0] + 6) / 10, 0, 1)
        rgb = rgb * (1 + leafy[..., None] * np.float32([0.02, 0.14, 0.08]))
        # The floor of a wood is brown in the photograph. Shade it green.
        canopy, rim, n = self.canopy()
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
        mix = cv2.GaussianBlur(street, (0, 0), 0.8).astype("f")[..., None] / 255
        out = yard * (1 - mix) + (drawn + 1.5 * grit) * mix
        wet = self.water > 0
        out[wet] = self.image[wet]
        self.image[:] = np.clip(out, 0, 255).astype("uint8")
        self.photo_ground = rgb
        self.street = street

    # Buildings

    shadow_tint = (0.36, 0.34, 0.28)

    def ink(self):
        super(CityBlock.__mro__[1], self).ink()

    def style(self, g, z):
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

    def facade(self, *args):
        super(CityBlock.__mro__[1], self).facade(*args)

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
            plain = np.median(rgb[good][:: max(1, count // 4000)], axis=0)
            soft = cv2.GaussianBlur(real.astype("f"), (0, 0), 1.0)[..., None]
        else:
            plain = np.float32(
                [[176, 174, 168], [150, 149, 146], [198, 196, 190]][g % 3]
            )
            soft = 0
        grit = noise(self.x + x, self.y + y, cols, rows, 1)[..., None]
        color = rgb * soft + plain * (1 - soft)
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
        leafy = np.clip(((nir - red) / (nir + red + 16) - 0.1) * 6, 0, 1)
        dark = np.clip((128 - green) / 40, 0, 1)
        canopy = cv2.GaussianBlur(leafy * dark, (0, 0), 0.9)
        # Noise separates equal peaks inside a dense stand.
        return canopy, rim, n

    def crowns(self):
        canopy, rim, n = self.canopy()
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
        for p, r in self.records("trees"):
            x, y = map(int, p[0])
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
        for x, y, reach in sorted(found, key=lambda t: (t[1], t[0])):
            inside = 0 <= x < SIZE and 0 <= y < SIZE
            if inside and (blocked[y, x] or self.water[y, x]):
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
        self.image[new] = grade(self.image)[new]

    def paint(self):
        import downtown
        from highways import draw_decks
        from waterfront import waterfront

        self.base()
        self.roads()
        self.landscape_photo()
        self.tidy(lambda: waterfront(self))
        terminal = bool(self.items.get("caltrain_yard"))
        if terminal:
            self.tidy(lambda: draw_decks(self, ground=True))
        self.structures(downtown.exclusions())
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


def tile(job):
    """One z6 tile to a folder. Returns its size."""
    col, row, folder, quality = job
    img = SurveyBlock(col, row).paint()
    path = folder / f"{col}_{row}.webp"
    if not cv2.imwrite(str(path), img[:, :, ::-1], [cv2.IMWRITE_WEBP_QUALITY, quality]):
        raise OSError(path)
    return path.stat().st_size
