"""Illustrated city surfaces on the survey grid. Works offline from the pinned survey."""

from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from scipy.spatial import cKDTree
from shapely import box

import ballpark
import ballpark_waterfront
import bay_bridge
import caltrain
import central
import freeways
import king
import west
from city import (
    ASPHALT,
    JOINT,
    LAWN,
    LAWN_DETAIL,
    LAWN_EDGE,
    PAVING,
    RED,
    WATER,
)
from lidar import A, B, K
from parcels import polygons
from plazas import PLAZA, landmarks
from render import GROUND, TREE, WINDOW
from salesforce import ParkScene
from surfaces import crown, grain, noise, scene, spread, tone, view

SURVEY = Path(__file__).with_name("corridor-imagery.npz")
# Muted city materials. Measured wall colours from the survey tint them.
PAINTED = np.array(
    [
        [214, 208, 196],
        [190, 186, 176],
        [176, 186, 190],
        [205, 192, 168],
        [222, 219, 210],
        [168, 172, 164],
        [196, 178, 164],
        [184, 190, 178],
        [208, 200, 190],
        [160, 168, 176],
    ],
    "f",
)
MASONRY = np.array(
    [
        [196, 186, 168],
        [170, 142, 120],
        [206, 200, 186],
        [184, 168, 146],
        [158, 122, 102],
        [212, 206, 194],
        [178, 170, 158],
        [190, 176, 152],
    ],
    "f",
)
CONCRETE = np.array(
    [
        [196, 194, 188],
        [180, 178, 172],
        [206, 203, 196],
        [170, 166, 158],
        [188, 182, 172],
    ],
    "f",
)
GLASS = np.array(
    [
        [106, 130, 146],
        [92, 116, 126],
        [118, 134, 142],
        [82, 98, 114],
        [122, 138, 142],
        [112, 108, 100],
        [88, 94, 100],
        [100, 120, 116],
    ],
    "f",
)
SIDEWALK = np.array([190, 187, 180], "f")
ROAD = np.array([104, 106, 110], "f")


@lru_cache(maxsize=1)
def survey():
    with np.load(SURVEY) as src:
        step = int(src["step"])
        # Remove single-pixel returns before finding larger planted areas.
        plants = src["plants"].copy()
        plants[~src["valid"]] = 0
        return (
            step,
            cv2.GaussianBlur(plants, (5, 5), 0.95),
            src["rgb"],
            src["light"],
            src["valid"],
        )


def matches(rgb, colors):
    result = np.zeros(rgb.shape[:2], "uint8")
    for c in colors:
        result |= cv2.inRange(rgb, c, c)
    return result != 0


class IllustratedScene(ParkScene):
    def __init__(self, x, y):
        super().__init__(x, y)
        freeways.prepare(self)
        west.prepare(self)

    def buildings(self):
        super().buildings()
        landmarks(self)
        bay_bridge.landmark(self)
        ballpark.landmark(self)
        ballpark_waterfront.landmark(self)
        west.landmark(self)
        caltrain.landmark(self)
        central.landmark(self)

    def roadbed(self):
        mask = np.zeros((self.h, self.w), "uint8")
        area = king.roadbed().intersection(
            box(self.x, self.y, self.x + self.w / self.s, self.y + self.h / self.s)
        )
        for part in polygons(area):
            ring = (np.asarray(part.exterior.coords) - [self.x, self.y]) * self.s
            cv2.fillPoly(mask, [np.rint(ring).astype("i")], 1)
        return mask > 0

    def landscape(self, rgb, trees):
        """Survey ground outside the streets, drawn streets inside them."""
        x, y, w, h, s = self.x, self.y, self.w, self.h, self.s
        grit = noise(x, y, w, h, s)[..., None]
        road = matches(rgb, [ASPHALT])
        red = matches(rgb, [RED])
        lawn = matches(rgb, [LAWN, LAWN_DETAIL, LAWN_EDGE])
        lot = matches(rgb, [PAVING, JOINT]) | lawn
        image = rgb.astype("f")
        line = ~(road | red | lot | matches(rgb, [WATER]))
        image[line] = image[line] * [0.86, 0.86, 0.9]
        image[road] = (ROAD + 2.6 * grit)[road]
        image[red] = ([150, 66, 62] + 3.2 * grit)[red]
        for edge, color in [
            ((237, 223, 199), SIDEWALK),
            ((255, 249, 225), SIDEWALK * 1.08),
            ((171, 162, 148), SIDEWALK * 0.93),
            ((95, 102, 109), ROAD * 0.86),
        ]:
            image[matches(rgb, [edge])] = color
        if lot.any():
            photo, seen = view(x, y, w, h, s)
            # A building leans over the ground beside it, so keep clear of walls.
            clear = cv2.erode((seen == 0).astype("uint8"), np.ones((9, 9), "uint8")) > 0
            photo = tone(photo)
            luma = photo.mean(axis=2)
            # The real roadway is wider than the drawn one. Pave over its traffic.
            paving = self.roadbed()
            clear &= ~paving
            good = clear & lot & (luma > 58)
            near, weight = spread(photo, good, 26 * s)
            far = SIDEWALK * 0.9
            base = (near + 0.05 * far) / (weight + 0.05)[..., None]
            base[paving] = SIDEWALK
            green = (base[..., 1] > base[..., 0]) & (base[..., 1] > base[..., 2])
            base = np.where(lawn[..., None] & ~green[..., None], [126, 140, 92], base)
            soft = cv2.GaussianBlur((clear & lot).astype("f"), (0, 0), 1.3 * s)[
                ..., None
            ]
            image[lot] = (photo * soft + (base + 3 * grit) * (1 - soft))[lot]
            # A concrete strip along the kerb hides parked cars at the edge.
            paved = cv2.distanceTransform(
                (lot | matches(rgb, [WATER])).astype("uint8"), cv2.DIST_L2, 5
            )
            strip = (
                np.clip(1.6 - paved / (11.0 * s), 0, 1)[..., None]
                * (lot & ~lawn)[..., None]
            )
            image[:] = image * (1 - strip) + (SIDEWALK + 2.2 * grit) * strip
        self.image = np.clip(image, 0, 255).astype("uint8")

        crowns = scene()["canopy"]
        spots = crowns[:, :2] @ A.T + B
        margin = 90
        near = (
            (spots[:, 0] > x - margin)
            & (spots[:, 0] < x + w / s + margin)
            & (spots[:, 1] > y - margin)
            & (spots[:, 1] < y + h / s + 160)
        )
        # The laser survey replaces the street inventory where it saw a crown.
        found = [
            (*p, i + 1000)
            for p, i in zip(spots[near].tolist(), np.flatnonzero(near).tolist())
        ]
        if found:
            index = cKDTree(np.array(found)[:, :2])
            trees = [t for t in trees if index.query(t[:2])[0] > 24]
        return trees + found

    def foliage(self):
        canopy = scene()["canopy"]
        s = self.s
        for e, n, record in sorted(self.data["trees"], key=lambda r: self.xy(r[:2])[1]):
            rng = np.random.default_rng(self.tree_seed(e, n))
            x, y = self.path([e, n])
            mx, my = self.x + x / s, self.y + y / s
            if (
                king.in_median(mx, my)
                or bay_bridge.on_deck(mx, my)
                or freeways.on_deck(mx, my)
            ):
                continue
            if 0 <= x < self.w and 0 <= y < self.h and self.kind[y, x] == PLAZA:
                continue
            if record >= 1000:
                _, _, tall, reach = canopy[int(record) - 1000]
            else:
                reach = min(3.4, max(1.5, 1.4 + 0.07 * record))
                tall = 2.4 * reach
            reach = min(reach, 4.6) * rng.uniform(0.94, 1.08)
            tall = min(tall, 15)
            rgb, alpha = crown(2 * reach * self.ppm, rng)
            m = len(rgb)
            left = x - m // 2
            top = round(y - self.kz * max(tall - reach, 1.0)) - m // 2
            r = round(reach * self.ppm)
            a, b = max(0, min(left, x - r)), max(0, min(top, y - r))
            right, bottom = min(self.w, x + 3 * r), min(self.h, max(top + m, y + 2 * r))
            if a >= right or b >= bottom:
                continue
            area = np.s_[b:bottom, a:right]
            kind, z, target = self.kind[area], self.height[area], self.image[area]
            shade = np.zeros(kind.shape, "f")
            cv2.ellipse(
                shade,
                (x + round(0.8 * r) - a, y + round(0.2 * r) - b),
                (round(1.05 * r), round(0.6 * r)),
                14,
                0,
                360,
                1,
                -1,
            )
            shade = cv2.GaussianBlur(shade, (0, 0), 1.5 * s) * (kind == GROUND)
            target[:] = target * (1 - shade[..., None] * np.float32([0.42, 0.4, 0.34]))
            layer = np.zeros((*kind.shape, 3), "f")
            cut = np.zeros(kind.shape, "f")
            u0, v0 = max(left, a), max(top, b)
            u1, v1 = min(left + m, right), min(top + m, bottom)
            if u0 >= u1 or v0 >= v1:
                continue
            layer[v0 - b : v1 - b, u0 - a : u1 - a] = rgb[
                v0 - top : v1 - top, u0 - left : u1 - left
            ]
            cut[v0 - b : v1 - b, u0 - a : u1 - a] = alpha[
                v0 - top : v1 - top, u0 - left : u1 - left
            ]
            cut *= (z < tall * 0.8) & (kind != PLAZA)
            target[:] = target * (1 - cut[..., None]) + layer * cut[..., None]
            kind[cut > 0.5] = TREE

    def style(self, g, z):
        """(kind, base colour) from year, use and the measured wall colour."""
        data = scene()
        if not 0 <= g < len(data["looks"]):
            return ("house" if z < 14 else "masonry"), PAINTED[g % 10]
        # Every level of a tower takes the materials of its main shaft. A low
        # podium keeps its own window type.
        g = data["tower"][g]
        shaft = data["top"][g + 1]
        if z > 0.45 * shaft:
            z = shaft
        year, use = data["looks"][g]
        home = "Residential" in use
        if z < 16 and (home or not use):
            kind, base = "house", PAINTED[(g * 7) % 10]
        elif z > 45 and (year >= 1958 or year == 0):
            kind, base = "glass", CONCRETE[g % 5]
        elif year >= 1995 and z > 16:
            kind, base = "modern", CONCRETE[g % 5]
        elif 1945 <= year < 1995:
            kind, base = "ribbon", CONCRETE[g % 5]
        else:
            kind, base = "masonry", MASONRY[(g * 5) % 8]
        r, gr, b, known = data["wall"][g]
        if known:
            real = np.array([r, gr, b])
            # Trust the hue more than the brightness, which depends on the sun.
            real = real * np.clip(178 / max(real.mean(), 1), 0.8, 1.7)
            base = 0.42 * base + 0.58 * np.clip(real, 95, 222)
        return kind, base

    def facade(self, y, x, elev, t, length, z, g, light):
        if g < 0:
            return west.facade(self, y, x, elev, t, length, z, g, light)
        kind, base = self.style(g, z)
        if g < len(scene()["tower"]):
            g = scene()["tower"][g]
        house, glass = kind == "house", kind == "glass"
        bay, storey = {
            "house": (2.5, 3.1),
            "masonry": (2.9, 3.7),
            "ribbon": (4.4, 3.7),
            "modern": (2.4, 3.3),
            "glass": (1.75, 3.9),
        }[kind]
        floors = max(1, round(z / storey))
        across = max(1, round(length / bay))
        a = t * across
        b = elev * floors / z
        col, level = np.floor(a), np.floor(b)
        dx, f = abs(a - col - 0.5), b - level
        edge = np.minimum(t, 1 - t) * length
        ground = level == 0
        # Daylight falls off toward the street between tall buildings.
        shade = light * (1.02 - 0.2 * np.exp(-elev / 9)) + 0.05 * elev / max(z, 30)
        rand = np.modf(
            np.abs(np.sin(col * 12.9898 + level * 78.233 + g * 3.7) * 43758.5)
        )[0]
        wide = ground & (length > 6) & (not house)
        if house:
            opening = (dx < 0.235) & (f > 0.27) & (f < 0.8)
            opening &= ~ground | (rand > 0.4)
            door = ground & (rand <= 0.4) & (dx < 0.42) & (f < 0.72)
        elif kind == "masonry":
            opening = (
                (dx < np.where(wide, 0.4, 0.23))
                & (f > np.where(wide, 0.12, 0.25))
                & (f < np.where(wide, 0.74, 0.78))
            )
        elif kind == "ribbon":
            opening = (dx < 0.455) & (f > 0.34) & (f < 0.82)
        elif kind == "modern":
            opening = (dx < np.where(rand > 0.72, 0.2, 0.41)) & (f > 0.12) & (f < 0.86)
        else:
            opening = (dx < 0.455) & (f > 0.2) & (f < 0.93)
        opening &= (edge > 0.25) & (elev < z - 0.9) & (elev > 0.3)
        color = shade[:, None] * base
        grit = grain(1)[(y + self.y * self.s) % 1024, (x + self.x * self.s) % 1024]
        color *= (1 + 0.018 * grit)[:, None]
        if house:
            color[door] *= 0.72
            # Window surrounds and a cornice are paler than the paint.
            trim = (dx < 0.3) & (f > 0.21) & (f < 0.86) & ~opening & (~ground)
            color[trim] = color[trim] * 0.72 + shade[trim, None] * np.float32(
                [62, 61, 58]
            )
        elif kind == "masonry":
            color[(f < 0.06) & (level > 0)] *= 0.86
            color[(f > 0.2) & (f < 0.25) & (dx < 0.27) & ~ground] *= 1.12
            color[ground & (f > 0.8)] *= 0.86
        elif glass:
            color[(f < 0.2)] *= 0.86
        # Panes reflect sky high up and darker neighbours low down.
        sky = 0.52 + 0.34 * np.clip(elev / max(z, 40), 0, 1)
        if glass or kind == "modern":
            sky += 0.07 * np.sin(t * length / 7 + elev / 23 + g) + 0.035 * np.cos(
                level * 2.1 + col * 0.35
            )
            sky += 0.1 * (rand - 0.5)
            tint = GLASS[(g * 5) % 8]
            if glass:
                tint = 0.8 * tint + 0.2 * base * 0.75
        else:
            sky += 0.26 * (rand - 0.5)
            tint = np.float32([104, 116, 124])
        color[opening] = ((0.35 + sky) * (0.45 + 0.6 * shade))[opening, None] * tint
        # Sill shadow at the head of every recessed window.
        if not glass:
            head = opening & (
                f > np.where(wide, 0.67, 0.71 if house or kind == "masonry" else 0.75)
            )
            color[head] *= 0.68
        top = z - elev
        color[(top < 0.75) & (top > 0.5)] *= 0.78
        color[top <= 0.5] *= 1.08
        color[edge < 0.12] *= 0.86
        self.kind[y[opening], x[opening]] = WINDOW
        self.image[y, x] = np.clip(color, 0, 255)

    def lean(self, g, z):
        leans = scene()["lean"]
        return leans[g] if 0 <= g < len(leans) else np.zeros(2, "f")

    def roof_finish(self, tile, show, dist, x, y, x0, y0, w, h, z, g):
        """The real roof from the survey, with a parapet drawn around it."""
        rows, cols = show.shape
        s = self.s
        data = scene()
        if g < 0:
            tile[show] = (
                np.float32([198, 196, 190])
                * (
                    1
                    + 0.02
                    * noise(self.x + x // s, self.y + y // s, cols, rows, s)[..., None]
                )
            )[show]
        else:
            photo, seen = view(
                self.x + x / s, self.y + y / s, cols, rows, s, z, self.lean(g, z)
            )
            # Any roof at this height will do: leftover slivers share a level.
            real = abs(data["top"][seen] - z) < 1.6
            real = cv2.erode(real.astype("uint8"), np.ones((3, 3), "uint8")) > 0
            photo = tone(photo)
            good = real & show
            count = good.sum()
            if count > 40:
                plain = np.median(photo[good][:: max(1, count // 4000)], axis=0)
            else:
                plain = np.float32(
                    [[176, 174, 168], [150, 149, 146], [198, 196, 190]][g % 3]
                )
            grit = noise(self.x + x // s, self.y + y // s, cols, rows, s)[..., None]
            flat = plain * (1 + 0.025 * grit)
            soft = (
                cv2.GaussianBlur(real.astype("f"), (0, 0), 1.0 * s)[..., None]
                if count > 40
                else 0
            )
            tile[show] = np.clip(photo * soft + flat * (1 - soft), 0, 255)[show]
        rim = show & (dist < 0.42)
        tile[rim] = np.clip(tile[rim] * 0.55 + np.float32([92, 91, 88]), 0, 255)
        inner = show & (dist >= 0.42) & (dist < 0.8)
        tile[inner] = tile[inner] * 0.8

    def fitting_top(self, a, b, take, z, rise, points):
        rows, cols = take.shape
        ratio = 0
        centre = np.mean(points, axis=0) @ A.T + B - [0, K * z]
        for g, top, rings in self.data["solids"]:
            if g >= 0 and abs(top - z) < 0.05:
                p = np.asarray(rings[0]) @ A.T + B - [0, K * z]
                if (p.min(axis=0) <= centre).all() and (p.max(axis=0) >= centre).all():
                    ratio = self.lean(g, z) * (z + rise) / z
                    break
        else:
            return (186, 185, 180)
        photo, _ = view(
            self.x + a / self.s,
            self.y + b / self.s,
            cols,
            rows,
            self.s,
            z + rise,
            ratio,
        )
        return np.clip(tone(photo)[take] * 1.04, 0, 255)

    def ink(self):
        """Soft contact shading. Real edges need no outline."""
        z = self.height
        edge = cv2.dilate(z, np.ones((3, 3), "uint8")) - z > 2
        self.image[edge] = self.image[edge] * [0.8, 0.81, 0.83]
        near = cv2.GaussianBlur(z, (0, 0), 5 * self.s)
        amount = np.clip((near - z) * 0.016, 0, 0.2)[:, :, None]
        self.image[:] = self.image * (1 - amount)
