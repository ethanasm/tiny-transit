"""Illustrated city surfaces on the survey grid. No network or photography in the app."""

from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from scipy.spatial import cKDTree

import ballpark
import ballpark_waterfront
import bay_bridge
import caltrain
import central
import freeways
import king
import west
from city import ASPHALT, JOINT, LAWN, LAWN_DETAIL, LAWN_EDGE, PAVING, RED
from parcels import lots, split
from plazas import PLAZA, landmarks
from render import GROUND, TREE, WINDOW
from salesforce import ParkScene, tree

SURVEY = Path(__file__).with_name("corridor-imagery.npz")
MASONRY = np.array(
    [
        [248, 235, 207],
        [198, 106, 76],
        [248, 245, 232],
        [233, 175, 110],
        [181, 202, 192],
        [239, 209, 170],
        [246, 237, 217],
        [198, 137, 104],
    ],
    "f",
)
HOUSES = np.array(
    [
        [203, 222, 215],
        [242, 188, 149],
        [250, 229, 169],
        [198, 212, 230],
        [243, 217, 215],
        [203, 223, 178],
        [174, 201, 211],
        [240, 232, 219],
    ],
    "f",
)
GLASS = np.array(
    [[115, 161, 186], [95, 150, 158], [111, 149, 177], [87, 124, 157], [138, 187, 195]],
    "f",
)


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


def sample(x, y):
    step, plants, rgb, light, valid = survey()
    i, j = int(x // step), int(y // step)
    if 0 <= j < valid.shape[0] and 0 <= i < valid.shape[1] and valid[j, i]:
        return int(plants[j, i]), rgb[j, i].astype(int), int(light[j, i])
    return None


def matches(rgb, colors):
    result = np.zeros(rgb.shape[:2], "uint8")
    for c in colors:
        result |= cv2.inRange(rgb, c, c)
    return result != 0


class IllustratedScene(ParkScene):
    def __init__(self, x, y):
        super().__init__(x, y)
        freeways.prepare(self)
        self.data["solids"] = [
            part for row in self.data["solids"] for part in split(row, lots())
        ]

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

    def landscape(self, rgb, trees):
        # Preserve street widths, painted markings, crosswalks and the water mask.
        # The source color IDs are still used by Scene to keep trees off the road.
        self.image = rgb.copy()
        self.image[matches(rgb, [ASPHALT])] = (120, 127, 138)
        self.image[matches(rgb, [RED])] = (213, 68, 61)
        ground = matches(rgb, [PAVING, JOINT, LAWN, LAWN_DETAIL, LAWN_EDGE])
        if not ground.any():
            return trees
        step, plants, *_ = survey()
        # Project each block independently using the same global sample centres.
        cols = (self.x + (np.arange(self.w, dtype="f") + 0.5) / self.s) / step - 0.5
        rows = (self.y + (np.arange(self.h, dtype="f") + 0.5) / self.s) / step - 0.5
        green = cv2.remap(plants, *np.meshgrid(cols, rows), cv2.INTER_LINEAR)
        # The dark track bed and its shadows also register as greenery.
        if (
            self.x < 7900
            and self.x + self.w / self.s > 1300
            and self.y + self.h / self.s > 16600
        ):
            green[
                king.in_median(
                    (cols[None, :] + 0.5) * step, (rows[:, None] + 0.5) * step
                )
            ] = 0
        parks = matches(rgb, [LAWN, LAWN_DETAIL, LAWN_EDGE])
        self.image[ground & ~parks] = (236, 219, 187)
        self.image[matches(rgb, [JOINT])] = (225, 204, 173)
        self.image[parks] = (171, 198, 109)
        self.image[matches(rgb, [LAWN_EDGE])] = (116, 158, 89)
        self.image[matches(rgb, [LAWN_DETAIL])] = (137, 176, 91)
        for threshold, color in [(155, (163, 192, 107)), (215, (129, 171, 88))]:
            self.image[ground & (green >= threshold)] = color

        # Surveyed crowns in gardens and courtyards complement street inventory
        # records. Use an absolute lattice so a tree spanning two blocks is identical.
        inventory = cKDTree(np.array(trees)[:, :2]) if trees else None
        grove = []
        for y in range((self.y // 30) * 30, self.y + self.h // self.s, 30):
            for x in range((self.x // 36) * 36, self.x + self.w // self.s, 36):
                key = self.tree_seed(x, y)
                u = x + key % 18 + 9
                v = y + (key // 18) % 14 + 8
                i, j = (u - self.x) * self.s, (v - self.y) * self.s
                if not (0 <= i < self.w and 0 <= j < self.h and ground[j, i]):
                    continue
                if green[j, i] < 163 + key % 68:
                    continue
                # Continuous lawns lack the tonal contrast of individual tree crowns.
                if (
                    np.ptp(
                        green[max(j - 38, 0) : j + 39 : 8, max(i - 38, 0) : i + 39 : 8]
                    )
                    < 105
                ):
                    continue
                if inventory and inventory.query([u, v])[0] < 26:
                    continue
                grove.append([u, v, 8 + key % 21])
        return trees + grove

    def foliage(self):
        # Use the same clustered, directional highlights as the park. Drawing
        # happens in a small local buffer so the depth test protects foreground roofs.
        for e, n, diameter in sorted(
            self.data["trees"], key=lambda row: self.xy(row[:2])[1]
        ):
            seed = self.tree_seed(e, n)
            rng = np.random.default_rng(seed)
            x, y = self.path([e, n])
            if (
                king.in_median(self.x + x / self.s, self.y + y / self.s)
                or bay_bridge.on_deck(self.x + x / self.s, self.y + y / self.s)
                or freeways.on_deck(self.x + x / self.s, self.y + y / self.s)
            ):
                continue
            if 0 <= x < self.w and 0 <= y < self.h and self.kind[y, x] == PLAZA:
                continue
            radius = min(25, max(10, 10 + 0.48 * diameter)) * rng.uniform(0.85, 1.16)
            px = round(radius * self.s)
            left, top = max(0, x - 2 * px), max(0, y - 4 * px)
            right, bottom = min(self.w, x + 3 * px), min(self.h, y + px)
            if left >= right or top >= bottom:
                continue
            area = np.s_[top:bottom, left:right]
            u, v = x - left, y - top
            kind = self.kind[area]
            z = self.height[area]
            target = self.image[area]
            shade = np.zeros_like(kind)
            cv2.ellipse(shade, (u + px, v), (px, round(0.56 * px)), 12, 0, 360, 1, -1)
            dark = (shade != 0) & (kind == GROUND)
            target[dark] = target[dark] * [0.73, 0.76, 0.8]
            crown = np.zeros_like(target)
            cv2.line(
                crown, (u, v), (u, v - 2 * px), (101, 76, 58), max(2, round(0.23 * px))
            )
            tree(crown, u / self.s, v / self.s - radius * 1.65, radius, rng)
            visible = (crown[:, :, 1] != 0) & (z < radius * 0.34) & (kind != PLAZA)
            target[visible] = crown[visible]
            kind[visible] = TREE

    def residential(self, ground_y, cutoff):
        return ground_y < cutoff

    def roof_sample(self, u, v):
        return sample(u, v)

    def facade(self, y, x, elev, t, length, z, g, light):
        if g < 0:
            return west.facade(self, y, x, elev, t, length, z, g, light)
        # Street level, floor line, piers and panes share a single local grid.
        # A short block in the Castro gets clapboards and trim, while office
        # towers alternate continuous spandrels, fins and limestone piers.
        house = z < 16 and self.residential(self.y + (y[0] + elev[0] * self.kz) / self.s, 11500)
        glass = z > 49 and (g % 6 not in (1, 4) or z > 150)
        spacing = (2.7 if house else 3.4) if not glass else (2.3 if g % 2 else 3.15)
        floors = max(1, round(z / (3.05 if house else 3.85)))
        a = t * max(1, round(length / spacing))
        b = elev * floors / z
        col = np.floor(a)
        level = np.floor(b)
        dx = abs(a - col - 0.5)
        dy = abs(b - level - 0.5)
        edge = np.minimum(t, 1 - t) * length
        lighting = light + 0.025 - 0.12 * np.exp(-elev / 10) + 0.06 * elev / z
        if glass:
            fins = g % 3 == 0
            pane = (dx < (0.36 if fins else 0.465)) & (dy < (0.44 if fins else 0.36))
            base = [198, 217, 218] if fins else [236, 236, 224]
            lighting[dy > 0.43] *= 0.74
            lighting[(b - level) < 0.08] += 0.22
            if fins:
                lighting[(a - col) < 0.05] += 0.19
        else:
            # Wide storefronts, arched headers in brick buildings and projecting sills.
            storefront = (level == 0) & (length > 6) & (not house)
            opening = np.where(storefront, 0.405, 0.285 if not house else 0.315)
            pane = (dx < opening) & (dy < np.where(storefront, 0.37, 0.295))
            if g % 4 == 1:
                pane &= (b - level) < 0.855 - 1.55 * dx * dx
            base = (HOUSES if house else MASONRY)[g % 8]
            lighting[(dx < opening + 0.039) & (dy < 0.34)] *= 0.57
            lighting[
                (dx < opening + 0.06) & (b - level < 0.22) & (b - level > 0.15)
            ] += 0.23
            lighting[(dy > 0.435) & (level % 4 == 0)] *= 0.82
            if house:
                lighting[(elev % 0.32) < 0.065] *= 0.88
                lighting[(dx > 0.34) & (dx < 0.385)] += 0.22
        pane &= (edge > 0.2) & (elev > 0.38) & (elev < z - 0.7)
        lighting[(edge < 0.14) | (z - elev < 0.16)] *= 0.67
        lighting[(z - elev < 0.75) & (z - elev > 0.46)] *= 0.65
        color = lighting[:, None] * np.asarray(base, "f")
        f = b - level
        if glass:
            reflect = (
                0.76
                + 0.28 * elev / z
                + 0.1 * np.cos(a * 0.55 + elev * 0.084)
                + 0.07 * np.sin(col * 19 + level * 6.2)
            )
            # Thin mullions, groups of reflective panes and recessed shade bands.
            reflect[dx < 0.032] *= 0.68
            reflect[(col + g) % 6 < 2] *= 1.07
            reflect[(level + g) % 9 == 0] *= 0.85
            reflect[(f < 0.26) & (dx < 0.35)] *= 1.13
            reflect[f > 0.72] *= 0.81
            color[pane] = (reflect * lighting)[pane, None] * GLASS[g % 5] + [7, 13, 19]
        else:
            value = 0.69 + 0.11 * np.sin(col * 3.7 + level * 14.2) + 0.16 * elev / z
            value[(dx < 0.028) | (f > 0.635)] *= 0.68
            value[(f < 0.35) & (np.cos(col * 5 + level) > 0.5)] += 0.23
            color[pane] = (value * lighting)[pane, None] * np.array([118, 158, 182]) + [
                5,
                12,
                15,
            ]
            # Deep trim under the cornice, lintels and individual transoms.
            color[(f > 0.81) & (f < 0.89) & (dx < opening + 0.05) & ~pane] *= 1.13
            color[(f > 0.58) & (f < 0.65) & pane] *= 0.68
            color[(z - elev > 0.2) & (z - elev < 0.45)] *= 1.17
            if g % 3 == 0 and not house:
                awning = (
                    (level == 0)
                    & (f > 0.767)
                    & (f < 0.934)
                    & (dx < 0.43)
                    & (edge > 0.2)
                )
                accent = ([44, 129, 116], [203, 86, 64], [66, 106, 141])[g // 3 % 3]
                color[awning] = accent
                color[awning & (f > 0.89)] = [248, 226, 180]
                pane &= ~awning
        self.kind[y[pane], x[pane]] = WINDOW
        self.image[y, x] = np.clip(color, 0, 255)

    def roof_finish(self, tile, show, dist, x, y, x0, y0, w, h, z, g):
        # A single palette choice per roof avoids printing photographic
        # shadows, cars or leaning towers onto visible building surfaces.
        u = self.x + (x0 + w * 0.5) / self.s
        v = self.y + (y0 + h * 0.5 + z * self.kz) / self.s
        reading = self.roof_sample(u, v)
        palette = [
            (246, 244, 235),
            (220, 222, 222),
            (236, 210, 179),
            (228, 224, 207),
            (248, 246, 240),
            (187, 194, 203),
        ]
        base = palette[g % len(palette)]
        if reading and z < 65:
            plants, rgb, light = reading
            if light > 175:
                base = (250, 248, 240)
            elif light > 76 and rgb[0] > rgb[2] + 21:
                base = (209, 144, 105)
            elif 62 < light < 112 and plants < 65:
                base = (180, 186, 191)
        yy, xx = np.nonzero(show)
        d = dist[yy, xx]
        grade = (1.025 - 0.07 * (xx + x - x0) / w + 0.025 * (yy + y - y0) / h).astype(
            "f"
        )
        # Low residential roofs have a ridge and a shaded return.
        if z < 15 and self.residential(v, 11900) and min(w, h) > 40 and g % 3:
            axis = (xx + x - x0) / w if h > w else (yy + y - y0) / h
            grade[axis > 0.5] *= 0.83
            grade[abs(axis - 0.5) < 0.012] *= 0.68
        # Register panels and skylights to the unclipped roof, so neighbouring
        # render blocks draw the same features, including across a tile edge.
        rx, ry = (xx + x - x0) / self.s, (yy + y - y0) / self.s
        if min(w, h) > 48 * self.s and g >= 0:
            grade[((rx % 32 < 1) | (ry % 32 < 1)) & (d > 1.2)] *= 0.94
            grade[(d > 0.95) & (d < 1.55)] *= 0.9
        color = grade[:, None] * base
        if min(w, h) > 54 * self.s and g >= 0 and g % 4:
            # Recessed lights with a curb, two or three panes and a cast shadow.
            # An inset grid leaves most of the roof quiet around survey equipment.
            a, b = (rx, ry) if w > h else (ry, rx)
            a = (a - 20 - g % 23) % 124
            b = (b - 19 - g % 19) % 99
            span = 17 if g % 2 else 25
            inset = d > 1.6
            shadow = inset & (a >= 3) & (b >= 3) & (a <= span + 4) & (b <= 14)
            color[shadow] *= [0.74, 0.77, 0.8]
            rim = inset & (a <= span) & (b <= 11)
            color[rim] = (103, 118, 124)
            color[rim & (a >= 1) & (b >= 1) & (a < span) & (b < 10)] = (255, 252, 233)
            panes = (
                rim
                & (a >= 2)
                & (b >= 2)
                & (b <= 8)
                & (a < span - 1)
                & ((a - 1) % 8 >= 1)
            )
            color[panes] = (103, 146, 162)
            color[panes & (b < 5)] = (158, 197, 203)
        for width, tone in [
            (0.95, (177, 174, 166)),
            (0.64, (102, 111, 115)),
            (0.47, (255, 250, 233)),
            (0.14, (81, 87, 95)),
        ]:
            color[d < width] = tone
        tile[yy, xx] = np.clip(color, 0, 255)
