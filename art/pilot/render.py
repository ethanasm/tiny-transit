"""Parallel oblique illustration with per-pixel visibility in metres above ground."""

import json
from pathlib import Path

import cv2
import numpy as np
from shapely.geometry import LineString, Point
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent
W, H = 1440, 1080
GROUND, WALL, WINDOW, ROOF, TREE = range(5)


def closed(points):
    return zip(points, points[1:] + points[:1])


class View:
    def __init__(self, name, scale=2):
        self.data = json.loads((ROOT / (name + ".json")).read_bytes())
        self.s = scale
        self.w, self.h = W * scale, H * scale
        self.ppm = (6.8 if name == "rincon" else 6.15) * scale
        angle = np.radians(45.3)
        self.matrix = self.ppm * np.array(
            [
                [-np.cos(angle), np.sin(angle)],
                [0.707 * np.sin(angle), 0.707 * np.cos(angle)],
            ]
        )
        self.center = np.array([self.w / 2, self.h * 0.545])
        self.kz = self.ppm * 0.65
        self.image = np.full((self.h, self.w, 3), [222, 211, 186], dtype="uint8")
        self.height = np.zeros((self.h, self.w), "f")
        self.kind = np.zeros((self.h, self.w), "uint8")

    def xy(self, points, z=0):
        return np.asarray(points) @ self.matrix.T + self.center - [0, self.kz * z]

    def path(self, pts, z=0):
        return np.round(self.xy(pts, z)).astype("int32")

    def streets(self):
        # Block geometry stays fixed. Widths come from the median centerline
        # to curb distance, markings are illustrative inside that envelope.
        roads = self.data["streets"]
        area = (
            unary_union([LineString(p).buffer(w) for _, w, _, p in roads])
            .buffer(3)
            .buffer(-3)
        )
        self.road_area = area
        # Subtle joints in unclassified paving keep plazas visually distinct
        # from the uninterrupted asphalt. They carry no routing information.
        for direction in [1, -1]:
            for i in np.arange(-240, 240, 4.5):
                p, q = self.path(
                    [[i - 240, -240 * direction], [i + 240, 240 * direction]]
                )
                cv2.line(self.image, p, q, (210, 199, 176), self.s)
        for extra, color in [
            (3.4, (171, 162, 148)),
            (3.2, (237, 223, 199)),
            (0.6, (255, 249, 225)),
            (0.3, (95, 102, 109)),
            (0, (135, 140, 144)),
        ]:
            region = area.buffer(extra)
            for poly in getattr(region, "geoms", [region]):
                cv2.fillPoly(
                    self.image,
                    [self.path(r.coords) for r in [poly.exterior, *poly.interiors]],
                    color,
                )
        cross = np.array(self.data["crossings"])
        for name, width, oneway, points in roads:
            a, b = np.array(points)[[0, -1]]
            length = np.linalg.norm(b - a)
            if length < 32:
                continue
            d = (b - a) / length
            side = np.array([-d[1], d[0]])

            def stripe(start, end, offset, thickness, color, a=a, d=d, side=side):
                q = a + side * offset
                cv2.fillConvexPoly(
                    self.image,
                    self.path(
                        [
                            q + d * u + side * v * thickness
                            for u, v in [
                                (start, -0.5),
                                (end, -0.5),
                                (end, 0.5),
                                (start, 0.5),
                            ]
                        ]
                    ),
                    color,
                )

            white = (255, 251, 225)
            for endpoint, sign, offset in [(a, 1, 0), (b, -1, length)]:
                if (
                    not len(cross)
                    or np.min(np.linalg.norm(cross - endpoint, axis=1)) > 3
                ):
                    continue
                other = [
                    r
                    for n, r, _, p in roads
                    if n != name
                    and min(
                        np.linalg.norm(endpoint - p[0]),
                        np.linalg.norm(endpoint - p[-1]),
                    )
                    < 1
                ]
                if not other:
                    continue
                curb = max(other) + 0.8
                for u in np.arange(-width + 1, width - 0.5, 1.15):
                    stripe(
                        offset + sign * curb,
                        offset + sign * (curb + 3.6),
                        u,
                        0.54,
                        white,
                    )
                stripe(
                    offset + sign * (curb + 5),
                    offset + sign * (curb + 5.4),
                    0,
                    2 * width - 1,
                    white,
                )
            lanes = max(1, round((width * 2 - 3) / 3.3))
            for i in range(1, lanes):
                x = (i / lanes - 0.5) * (width * 2 - 3)
                if oneway not in ("F", "T") and abs(x) < 0.2:
                    for u in [-0.16, 0.16]:
                        stripe(16, length - 16, u, 0.13, (250, 197, 111))
                else:
                    for u in np.arange(16, length - 16, 6):
                        stripe(u, min(u + 2.5, length - 15), x, 0.16, white)

    shadow_tint = (0.27, 0.25, 0.215)

    def shadows(self):
        matte = np.zeros_like(self.kind)
        for _, z, rings in self.data["solids"]:
            shift = np.array([0.24, 0.15]) * self.ppm * z
            for ring in rings[:1]:
                p = self.xy(ring)
                cv2.fillPoly(matte, [np.int32(p + shift)], 1)
                for a, b in closed(list(p)):
                    cv2.fillConvexPoly(matte, np.int32([a, b, b + shift, a + shift]), 1)
        mask = cv2.GaussianBlur(matte.astype("f"), (0, 0), 1.8 * self.s)[:, :, None]
        self.image[:] = self.image * (1 - mask * np.array(self.shadow_tint, "f"))

    def wall(self, a, b, z, g, style):
        p, q = self.xy([a, b])
        if p[0] > q[0]:
            p, q = q, p
        left = max(0, round(p[0]))
        right = min(round(q[0]), self.w)
        if left >= right:
            return
        top = max(0, int(min(p[1], q[1]) - self.kz * z))
        bottom = min(self.h, int(max(p[1], q[1])) + 1)
        if top >= bottom:
            return
        x = (np.arange(left, right, dtype="f") + 0.5 - p[0]) / (q[0] - p[0])
        h = (
            p[1] + x * (q[1] - p[1]) - np.arange(top, bottom, dtype="f")[:, None] - 0.5
        ) / self.kz
        prev = self.height[top:bottom, left:right]
        rows, cols = np.where((h > prev + 0.015) & (h <= z + 0.07))
        if not len(rows):
            return
        elev = h[rows, cols].astype("f")
        prev[rows, cols] = elev
        y = rows + top
        u = cols + left
        self.kind[y, u] = WALL
        length = np.linalg.norm(np.subtract(a, b))
        # Shading follows the wall normal, with a pale reflected sky near the crown.
        slope = (q[1] - p[1]) / np.linalg.norm(q - p)
        light = 0.87 - 0.22 * slope
        if not style:
            self.image[y, u] = np.array([226, 218, 196]) * light
            return
        self.facade(y, u, elev, x[cols], length, z, g, light)

    def facade(self, y, u, elev, fraction, length, z, g, light):
        palette = [
            (247, 228, 190),
            (195, 112, 76),
            (241, 223, 200),
            (235, 191, 131),
            (209, 219, 210),
            (215, 152, 111),
        ]
        glass = z > 54 and g % 5 != 0
        base = (224, 227, 218) if glass else palette[g % len(palette)]
        fins = glass and (g % 3 == 0 or g == 44)
        tint = (light - 0.14 * np.exp(-elev / 12) + 0.05 * elev / z).astype("f")
        count = max(1, round(length / (2.08 if glass else 3.05)))
        v = (fraction * count).astype("f")
        f = (elev / 3.6).astype("f")
        dx = np.abs(v % 1 - 0.5)
        dy = np.abs(f % 1 - 0.5)
        col = np.floor(v)
        floor = np.floor(f)
        edge = np.minimum(fraction, 1 - fraction) * length
        if glass:
            pane = (dy < (0.47 if fins else 0.38)) & (dx < (0.325 if fins else 0.46))
            tint[dy > 0.46] *= 0.76
        else:
            pane = (dy < 0.31) & (dx < 0.32)
            tint[(dy < 0.36) & (dx < 0.36)] *= 0.62
            tint[(dy > 0.39) & (floor % 4 == 0)] *= 0.91
            tint[(f % 1 < 0.19) & (f % 1 > 0.12) & (dx < 0.38)] *= 1.16
        pane &= (edge > 0.18) & (elev < z - 0.65) & (elev > 0.45)
        tint[(edge < 0.10) | (z - elev < 0.12)] *= 0.64
        tint[(z - elev < 0.65) & (z - elev > 0.43)] *= 0.77
        color = tint[:, None] * np.asarray(base, "f")
        variability = np.sin(col * 237.2 + floor * 45.9 + g * 7.1)
        value = (
            tint * (0.72 + 0.25 * elev / z)
            + 0.085 * variability
            + 0.055 * np.cos(v * 0.5 + f * 0.4)
        )
        value[(v % 1 < 0.29) | (f % 1 > 0.68)] *= 0.76
        value[dx < 0.035] *= 0.72
        if fins:
            value[dy > 0.42] *= 0.55
        value[(f % 1 < 0.28) & (variability > 0.54)] += 0.23
        value[dy > 0.34] *= 0.75
        blue = (
            [[124, 162, 192], [136, 183, 180], [123, 165, 178], [103, 143, 179]][g % 4]
            if glass
            else [110, 147, 162]
        )
        value += 0.15 * np.cos(elev / 30 + g) + 0.06
        if glass:
            value += 0.14 * np.cos((fraction * length + elev * 0.32) / 4)
            if fins:
                value *= 0.85
        color[pane] = value[pane, None] * np.array(blue, "f") + [4, 10, 19]
        self.kind[y[pane], u[pane]] = WINDOW
        self.image[y, u] = np.clip(color, 0, 255)

    def roof(self, rings, z, g, style):
        paths = [self.path(r, z) for r in rings]
        x, y, w, h = cv2.boundingRect(paths[0])
        origin_x, origin_y = x, y
        x1 = min(x + w, self.w)
        y1 = min(y + h, self.h)
        x = max(0, x)
        y = max(0, y)
        if x >= x1 or y >= y1:
            return
        mask = np.zeros((y1 - y, x1 - x), "uint8")
        cv2.fillPoly(mask, paths, 1, offset=(-x, -y))
        prev = self.height[y:y1, x:x1]
        show = (mask > 0) & (prev <= z + 0.1)
        prev[show] = z
        self.kind[y:y1, x:x1][show] = ROOF
        tile = self.image[y:y1, x:x1]
        if not style:
            tile[show] = [255, 249, 223]
            return
        dist = (
            cv2.distanceTransform(np.pad(mask, 1, constant_values=1), cv2.DIST_L2, 3)[
                1:-1, 1:-1
            ]
            / self.ppm
        )
        self.roof_finish(tile, show, dist, x, y, origin_x, origin_y, w, h, z, g)

    def roof_finish(self, tile, show, dist, x, y, origin_x, origin_y, w, h, z, g):
        base = [
            (226, 211, 182),
            (203, 191, 175),
            (239, 235, 214),
            (192, 183, 165),
            (222, 213, 200),
        ][g % 5]
        yy, xx = np.nonzero(show)
        grade = (
            1
            - 0.075 * ((xx + x - origin_x) / max(1, w))
            + 0.05 * ((yy + y - origin_y) / max(1, h))
        ).astype("f")
        tile[show] = np.clip(grade[:, None] * base, 0, 255)
        for limit, c in [
            (1.1, (175, 167, 154)),
            (0.65, (124, 130, 133)),
            (0.49, (255, 247, 223)),
            (0.17, (83, 89, 97)),
        ]:
            tile[show & (dist < limit)] = c

    def details(self):
        # Rooftop casings and cast shadows are clipped to their visible host roof.
        for z, rise, points in self.data["equipment"]:
            base = self.path(points, z)
            cap = self.path(points, z + rise)
            x, y, w, h = cv2.boundingRect(np.vstack([base, cap]))
            a = max(0, x - 2)
            b = max(0, y - 2)
            right = min(self.w, x + w + int(rise * self.ppm) + 2)
            bottom = min(self.h, y + h + int(rise * self.ppm) + 2)
            if a >= right or b >= bottom:
                continue
            target = self.image[b:bottom, a:right]
            visible = (abs(self.height[b:bottom, a:right] - z) < 0.05) & (
                self.kind[b:bottom, a:right] == ROOF
            )
            if not visible.any():
                continue
            paint = target.copy()
            top = np.int32(cap - [a, b])
            down = np.int32(base - [a, b])
            cv2.fillConvexPoly(
                paint,
                np.int32(down + rise * self.ppm * np.array([0.42, 0.23])),
                (155, 151, 140),
            )
            hull = cv2.convexHull(np.vstack([top, down]))
            cv2.fillConvexPoly(paint, hull, (128, 143, 148))
            cv2.polylines(paint, [hull], True, (80, 91, 103), self.s)
            cv2.fillConvexPoly(paint, top, (249, 242, 222))
            cv2.polylines(paint, [top], True, (104, 111, 115), self.s)
            if cv2.contourArea(top) > 370 * self.s**2:
                for t in np.linspace(0.2, 0.8, 6):
                    start = top[0] * (1 - t) + top[3] * t
                    end = top[1] * (1 - t) + top[2] * t
                    cv2.line(
                        paint,
                        np.int32(start * 0.85 + end * 0.15),
                        np.int32(start * 0.15 + end * 0.85),
                        (163, 170, 167),
                        self.s,
                    )
            target[visible] = paint[visible]

    def foliage(self):
        rng = np.random.default_rng(670)
        carriageway = self.road_area.buffer(-1.4)
        for east, north, dbh in sorted(
            self.data["trees"], key=lambda t: self.xy(t[:2])[1]
        ):
            if carriageway.contains(Point(east, north)):
                continue
            x, y = self.path([east, north])
            if hasattr(self, "tree_seed"):
                rng = np.random.default_rng(self.tree_seed(east, north))
            size = min(4.1, max(1.7, 1.5 + 0.085 * dbh)) * rng.uniform(0.84, 1.12)
            r = round(self.ppm * size)
            if not (-r < x < self.w + r and -r < y < self.h + 4 * r):
                continue
            a, b = max(0, x - r * 2), max(0, y - 4 * r)
            target = self.image[b : y + r, a : x + 3 * r]
            if not target.size:
                continue
            height = self.height[b : y + r, a : x + 3 * r]
            kind = self.kind[b : y + r, a : x + 3 * r]
            u, v = x - a, y - b
            paint = target.copy()
            shade = np.zeros_like(height)
            cv2.ellipse(shade, (u + r, v), (r, round(0.62 * r)), 12, 0, 360, 1, -1)
            dark = (shade > 0) & (kind == GROUND)
            paint[dark] = paint[dark] * [0.72, 0.77, 0.79]
            cv2.line(
                paint, (u, v), (u, v - 2 * r), (100, 79, 65), max(2, int(0.23 * r))
            )
            mask = np.zeros_like(height)
            tone = rng.uniform(0.82, 1.08)
            for i in range(15):
                angle = i * 2.4
                dx, dy = np.cos(angle) * r * 0.63, np.sin(angle) * r * 0.59
                if i == 0:
                    dx = dy = 0
                rr = int(r * rng.uniform(0.38, 0.53)) if i else int(0.88 * r)
                p = (round(u + dx), round(v - 2 * r + dy))
                cv2.circle(mask, p, rr, 1, -1)
                c = np.array([79, 138, 88]) * tone * (1 - 0.35 * (dx + dy) / r)
                cv2.circle(paint, p, rr, tuple(c), -1)
                cv2.circle(
                    paint,
                    (p[0] - rr // 4, p[1] - rr // 4),
                    int(rr * 0.68),
                    tuple(c * [1.37, 1.17, 0.97]),
                    -1,
                )
            show = (mask > 0) & (height < size * 2.4)
            target[height == 0] = paint[height == 0]
            target[show] = paint[show]
            kind[show] = TREE

    def ink(self):
        # Fine line at depth discontinuities. Recessed edges receive soft shading.
        z = self.height
        edge = cv2.dilate(z, np.ones((3, 3), "uint8")) - z > 2
        self.image[edge] = self.image[edge] * [0.62, 0.67, 0.73]
        near = cv2.GaussianBlur(z, (0, 0), 5 * self.s)
        amount = np.clip((near - z) * 0.018, 0, 0.22)[:, :, None]
        self.image[:] = self.image * (1 - amount)

    def draw(self, style=True):
        self.streets()
        if style:
            self.shadows()
        for g, z, rings in sorted(
            self.data["solids"], key=lambda r: r[1], reverse=True
        ):
            for ring in rings:
                for a, b in closed(ring):
                    self.wall(a, b, z, g, style)
            self.roof(rings, z, g, style)
        if style:
            self.details()
            self.foliage()
            self.ink()
        return cv2.resize(self.image, (W, H), interpolation=cv2.INTER_AREA)


def write(path, pixels):
    image = pixels if pixels.ndim == 2 else pixels[:, :, ::-1]
    if not cv2.imwrite(str(path), image):
        raise OSError(path)


def render(out, name):
    view = View(name)
    art = view.draw()
    write(out / f"{name}.png", art)
    mask = cv2.resize(
        (view.kind == WINDOW).astype("uint8") * 255,
        (W, H),
        interpolation=cv2.INTER_AREA,
    )
    write(out / f"{name}-windows.png", mask)
    before = View(name).draw(style=False)
    write(out / f"{name}-comparison.png", np.hstack([before, art]))
    print(name, "visible window coverage", round(mask.mean() / 2.55, 1), "%")


if __name__ == "__main__":
    folder = ROOT / "previews"
    folder.mkdir(exist_ok=True)
    for name in ["rincon", "financial"]:
        render(folder, name)
