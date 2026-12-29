"""Drawn facades, roofs and trees of the All SF map.

The Market Street map paints its buildings from aerial photographs, looked up by
its own building ids (art/pilot/illustration.py). The city map has different ids
and no such survey, so it keeps these generated materials.
"""

import cv2
import numpy as np

import west
from render import WINDOW, View
from salesforce import S, oval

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


# The All SF map's Salesforce Tower (art/pilot/salesforce.py explains the order).
TOWER_TONES = (
    (65, 116, 139),
    (1, 0.84, 0.74),
    33,
    (188, 204, 203),
    36,
    (255, 253, 240),
)


def tree(img, x, y, r, rng):
    # Irregular lobes and clustered highlights keep adjacent crowns distinct.
    col = np.array(
        [
            (63, 129, 87),
            (116, 157, 66),
            (80, 144, 77),
            (146, 170, 69),
            (57, 134, 111),
            (167, 120, 65),
        ]
    )[rng.choice(6, p=[0.2, 0.21, 0.29, 0.13, 0.14, 0.03])]
    a = np.arange(22) * np.pi / 11
    pts = (
        np.array([x, y])
        + np.column_stack([np.cos(a), 0.86 * np.sin(a)])
        * rng.uniform(0.85, 1.13, (22, 1))
        * r
    )

    def paint(q, c):
        cv2.fillPoly(img, [np.rint(q * S).astype("i")], tuple(map(int, c)), cv2.LINE_AA)

    paint(pts + [1, 2], (47, 83, 71))
    paint(pts, col * 0.78)
    paint((pts - [x, y]) * 0.91 + [x - r * 0.09, y - r * 0.12], col)
    for i in range(6):
        dx, dy = rng.uniform(-0.64, 0.28, 2) * r
        oval(
            img,
            x + dx,
            y + dy,
            r * 0.32,
            r * 0.25,
            tuple(map(int, np.minimum(255, col * [1.19, 1.12, 1] + [7, 8, 3]))),
        )


class CityShaders:
    """Mix in ahead of IllustratedScene."""

    shadow_tint = (0.26, 0.205, 0.13)
    ink = View.ink

    def facade(self, y, x, elev, t, length, z, g, light):
        if g < 0:
            return west.facade(self, y, x, elev, t, length, z, g, light, graded=False)
        # Street level, floor line, piers and panes share a single local grid.
        # A short block in the Castro gets clapboards and trim, while office
        # towers alternate continuous spandrels, fins and limestone piers.
        house = z < 16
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
        # gardens reads the terrain when imported, which a test may not have.
        from gardens import roof_color

        u = self.x + (x0 + w * 0.5) / self.s
        v = self.y + (y0 + h * 0.5 + z * self.kz) / self.s
        reading = roof_color(u, v)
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
        if z < 15 and min(w, h) > 40 and g % 3:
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
