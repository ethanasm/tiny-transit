"""Render the ground plane in the map manifest's full-resolution pixel space."""

import json
import math
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from shapely import (
    LineString,
    Point,
    Polygon,
    STRtree,
    box,
    contains_xy,
    make_valid,
    union_all,
)
from shapely.ops import substring

import king

ROOT = Path(__file__).resolve().parent
MANIFEST = ROOT.parents[1] / "web/public/lidar/manifest.json"
DATA = ROOT / ".local/city.json"
SUBPIXEL = 8
PAVING = (222, 211, 186)
JOINT = (214, 203, 180)
WATER = (148, 184, 184)
ASPHALT = (135, 140, 144)
WHITE = (255, 251, 225)
YELLOW = (250, 197, 111)
RED = (169, 86, 70)
LAWN = (177, 189, 150)
LAWN_EDGE = (157, 172, 132)
LAWN_DETAIL = (166, 181, 141)

# Illustrative planting on the pedestrian ground at the foot of Market.
PLAZA_TREES = (
    (9746, 23636, 9),
    (9824, 23636, 10),
    (10023, 23637, 9),
    (10110, 23636, 10),
    (10628, 23696, 10),
    (10724, 23709, 9),
    (10943, 23638, 11),
    (10998, 23578, 9),
    (11271, 23799, 12),
    (11367, 23756, 10),
    (11513, 23723, 11),
)


class Projection:
    def __init__(self, manifest):
        self.matrix = np.asarray(manifest["georef"]).reshape(2, 3)
        self.inverse = np.linalg.inv(self.matrix[:, :2])

    def xy(self, points):
        return np.asarray(points) @ self.matrix[:, :2].T + self.matrix[:, 2]

    def metres(self, pixels):
        return (np.asarray(pixels) - self.matrix[:, 2]) @ self.inverse.T


class Crop:
    def __init__(self, projection, x0, y0, width, height, scale):
        self.projection = projection
        self.origin = np.array([x0, y0])
        self.scale = scale
        self.width = width * scale
        self.height = height * scale
        self.padding = 4 * scale
        corners = projection.metres(
            self.origin + [[0, 0], [width, 0], [0, height], [width, height]]
        )
        self.lo, self.hi = corners.min(axis=0), corners.max(axis=0)

    @property
    def shape(self):
        return self.height + 2 * self.padding, self.width + 2 * self.padding

    def bounds(self, margin):
        return box(*(self.lo - margin), *(self.hi + margin))

    def path(self, points):
        # Quantize in global pixels so subpixel strokes keep phase across crops.
        factor = self.scale * (1 << SUBPIXEL)
        vertices = np.rint(self.projection.xy(points) * factor)
        return (vertices - self.origin * factor + (self.padding << SUBPIXEL)).astype(
            "int32"
        )

    def fill(self, image, rings, color):
        if len(rings):
            paths = (
                list(self.path(rings))
                if isinstance(rings, np.ndarray)
                else [self.path(ring) for ring in rings]
            )
            cv2.fillPoly(image, paths, color, shift=SUBPIXEL)

    def polygon(self, image, polygon, color):
        if polygon.is_empty:
            return
        if polygon.geom_type == "Polygon":
            self.fill(
                image, [r.coords for r in (polygon.exterior, *polygon.interiors)], color
            )
            return
        for part in getattr(polygon, "geoms", []):
            self.polygon(image, part, color)

    def line(self, image, points, color, width):
        cv2.polylines(
            image, [self.path(points)], False, color, width, cv2.LINE_8, SUBPIXEL
        )

    def output(self, image):
        p = self.padding
        return np.ascontiguousarray(image[p : p + self.height, p : p + self.width])


class Road:
    def __init__(self, name, width, oneway, points):
        self.name = name
        self.width = width
        self.oneway = oneway
        self.points = np.asarray(points)
        self.line = LineString(points)
        self.distance = np.r_[
            0, np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))
        ]
        self.length = self.distance[-1]
        self.area = self.line.buffer(width, quad_segs=6)
        self.crossings = []

    def at(self, distances):
        return np.stack(
            [np.interp(distances, self.distance, axis) for axis in self.points.T],
            axis=-1,
        )

    def tangent(self, distance):
        delta = self.at(distance + 0.8) - self.at(distance - 0.8)
        return delta / np.linalg.norm(delta)

    def strips(self, starts, ends, offsets, width):
        a, b = self.at(starts), self.at(ends)
        delta = b - a
        side = delta[:, [1, 0]] * [-1, 1] / np.linalg.norm(delta, axis=1)[:, None]
        offset = np.asarray(offsets).reshape(-1, 1)
        low, high = side * (offset - width / 2), side * (offset + width / 2)
        return np.stack([a + low, b + low, b + high, a + high], axis=1)

    def markings(self, crop, image):
        length = self.length
        if length < 18 or self.width < 2.75:
            return
        start = 13.0
        end = length - 13.0
        gaps = []
        for center, signs in self.crossings:
            for sign, setback in signs:
                a = center + sign * setback
                b = center + sign * (setback + 3.6)
                offsets = np.arange(-self.width + 1, self.width - 0.5, 1.15)
                if len(offsets):
                    crop.fill(
                        image,
                        self.strips(
                            np.full_like(offsets, a),
                            np.full_like(offsets, b),
                            sign * offsets,
                            0.54,
                        ),
                        WHITE,
                    )
                a = center + sign * (setback + 5)
                b = center + sign * (setback + 5.4)
                crop.fill(image, self.strips([a], [b], 0, 2 * self.width - 1), WHITE)
            if signs:
                gap = max(setback for _, setback in signs) + 5.7
                gaps.append((center - gap, center + gap))
        for lo, hi in sorted(gaps):
            self.lane_stripes(crop, image, start, min(end, lo))
            start = max(start, hi)
        self.lane_stripes(crop, image, start, end)

    def lane_stripes(self, crop, image, start, end):
        if end - start < 0.3:
            return
        lanes = max(1, round((2 * self.width - 3) / 3.3))
        span = 2 * self.width - 3
        for lane in range(1, lanes):
            offset = (lane / lanes - 0.5) * span
            if self.oneway not in ("F", "T") and abs(offset) < 0.2:
                for center in (-0.18, 0.18):
                    path = substring(self.line, start, end).offset_curve(center)
                    crop.polygon(image, path.buffer(0.075, cap_style="flat"), YELLOW)
                continue
            starts = np.arange(start, end - 0.3, 6)
            crop.fill(
                image,
                self.strips(starts, np.minimum(starts + 2.5, end), offset, 0.17),
                WHITE,
            )


def place_crossings(roads, index, crossings):
    # Continental Crosswalks locates intersections. Derive the position of each
    # striped arm from the width and angle of the streets that meet there.
    for e, n in crossings:
        point = Point(e, n)
        nearby = []
        for i in index.query(
            point, predicate="dwithin", distance=king.HALF_SPACING + 4
        ):
            road = roads[i]
            if road.line.distance(point) > 3.6 and road.name != "KING DIVIDED":
                continue
            distance = road.line.project(point)
            nearby.append((road, distance, road.tangent(distance)))
        for road, distance, direction in nearby:
            setbacks = []
            for other, _, across in nearby:
                sine = abs(direction[0] * across[1] - direction[1] * across[0])
                if other.name != road.name and sine > 0.46:
                    span = other.width + (
                        king.HALF_SPACING if other.name == "KING DIVIDED" else 0
                    )
                    setbacks.append(span / max(0.62, sine) + 0.85)
            if not setbacks or any(abs(d - distance) < 3 for d, _ in road.crossings):
                continue
            setback = max(setbacks)
            signs = [
                (sign, setback)
                for sign, room in [(-1, distance), (1, road.length - distance)]
                if room > setback + 5.5
            ]
            if signs:
                road.crossings.append((distance, signs))


@lru_cache(maxsize=1)
def load_city():
    manifest = json.loads(MANIFEST.read_bytes())
    data = json.loads(DATA.read_bytes())
    if data["origin"] != manifest["origin"]:
        raise ValueError("City data origin differs from the map manifest")
    projection = Projection(manifest)
    roads = [
        Road(*street)
        for street in king.streets(data["streets"], projection)
        if len(street[3]) >= 2
    ]
    roads = [road for road in roads if road.length > 0]
    road_index = STRtree([road.line for road in roads])
    place_crossings(roads, road_index, data["crossings"])
    land = [Polygon(rings[0], rings[1:]) for rings in data["land"]]
    shores = [LineString(points) for points in data["shoreline"] if len(points) >= 2]
    parks = []
    if data.get("parks"):
        coastline = union_all(land)
        for _, rings in data["parks"]:
            polygon = make_valid(Polygon(rings[0], rings[1:])).intersection(coastline)
            if not polygon.is_empty:
                parks.append((polygon, polygon.buffer(-1)))
    lanes = list(transit_lanes(data["lanes"]))
    trees = np.asarray(data["trees"], dtype=float).reshape(-1, 3)
    trees[:, :2] = projection.xy(trees[:, :2])
    plantings = np.asarray(PLAZA_TREES, dtype=float)
    for tree in plantings:
        if not np.any(np.sum((trees[:, :2] - tree[:2]) ** 2, axis=1) < 22**2):
            trees = np.vstack((trees, tree))
    return projection, roads, road_index, land, shores, parks, lanes, trees


def paint_parks(crop, image, parks):
    bounds = crop.bounds(4)
    visible = [(edge, lawn) for edge, lawn in parks if edge.intersects(bounds)]
    if not visible:
        return
    spacing = np.array([5.0, 4.0])
    lo = np.floor((crop.lo - 5) / spacing).astype(int)
    hi = np.ceil((crop.hi + 5) / spacing).astype(int)
    e, n = np.meshgrid(np.arange(lo[0], hi[0]), np.arange(lo[1], hi[1]))
    # Place faint grass strokes with stable offsets in the city grid.
    east = (e * spacing[0] + (n % 2) * 2.5 + ((e * 13 + n * 3) % 6) * 0.2).ravel()
    north = (n * spacing[1] + ((e * 7 + n * 11) % 8) * 0.2).ravel()
    for edge, lawn in visible:
        crop.polygon(image, edge, LAWN_EDGE)
        crop.polygon(image, lawn, LAWN)
        inside = contains_xy(lawn, east, north)
        points = np.column_stack((east[inside], north[inside]))
        if len(points):
            strokes = np.stack([points, points + [0.42, 0.22]], axis=1)
            cv2.polylines(
                image,
                list(crop.path(strokes)),
                False,
                LAWN_DETAIL,
                crop.scale,
                cv2.LINE_8,
                SUBPIXEL,
            )


def paint_ferry_plazas(crop, image):
    """Dress the open ground between Steuart, Market and the two waterfront lanes."""
    x, y = crop.origin
    if (
        x > 12000
        or y > 24050
        or x + crop.width / crop.scale < 9580
        or y + crop.height / crop.scale < 23360
    ):
        return

    def fill(region, color):
        for poly in getattr(region, "geoms", (region,)):
            if poly.geom_type == "Polygon" and not poly.is_empty:
                crop.fill(
                    image,
                    [
                        crop.projection.metres(ring.coords)
                        for ring in (poly.exterior, *poly.interiors)
                    ],
                    color,
                )

    # Trace the plazas in map pixels against the municipal road and park edges.
    # The foot of Market and the gaps between beds stay open to pedestrians.
    forecourts = [
        Polygon(
            [
                (9580, 23548),
                (10367, 23547),
                (10402, 23586),
                (10385, 23733),
                (10103, 23742),
                (9800, 23765),
                (9580, 23788),
            ]
        ),
        Polygon(
            [
                (10459, 23475),
                (10580, 23361),
                (10875, 23361),
                (11196, 23566),
                (11118, 23705),
                (11046, 23853),
                (10764, 23788),
                (10447, 23731),
            ]
        ),
        Polygon(
            [
                (9677, 23856),
                (10202, 23814),
                (10401, 23809),
                (10617, 23843),
                (10821, 23912),
                (11030, 23974),
                (11069, 24028),
                (10522, 23991),
                (9959, 23920),
                (9700, 23887),
            ]
        ),
    ]
    for i, area in enumerate(forecourts):
        fill(area, (183, 163, 141))
        paving = area.buffer(-5)
        fill(paving, (213, 188, 165) if i == 1 else (220, 200, 176))
        left, top, right, bottom = map(int, paving.bounds)
        for row in range(top + 14, bottom, 17):
            cuts = [LineString([(left, row), (right, row)])]
            cuts.extend(
                LineString([(col, row), (col, row + 17)])
                for col in range(left + (row % 2) * 19, right, 38)
            )
            for cut in cuts:
                clipped = paving.intersection(cut)
                for line in getattr(clipped, "geoms", (clipped,)):
                    if line.geom_type == "LineString" and not line.is_empty:
                        crop.line(
                            image,
                            crop.projection.metres(line.coords),
                            (198, 174, 152),
                            crop.scale,
                        )

    walks = [
        ([(9940, 23550), (9933, 23616), (9948, 23676), (9962, 23732)], 15),
        (
            [
                (10450, 23503),
                (10556, 23569),
                (10655, 23603),
                (10836, 23652),
                (11079, 23790),
            ],
            16,
        ),
        ([(10845, 23401), (10869, 23532), (10836, 23652), (10771, 23770)], 12),
        ([(10424, 23823), (10412, 23884), (10406, 23957)], 28),
        (
            [
                (11199, 23869),
                (11308, 23785),
                (11433, 23738),
                (11544, 23733),
                (11707, 23777),
                (11856, 23714),
            ],
            8,
        ),
    ]
    for points, width in walks:
        center = LineString(points)
        fill(center.buffer(width + 3), (170, 159, 133))
        fill(center.buffer(width), (232, 216, 189))

    beds = [
        ([(9699, 23647), (9867, 23647)], 14),
        ([(9993, 23646), (10160, 23646)], 16),
        ([(10596, 23703), (10744, 23729)], 17),
        ([(10937, 23643), (11009, 23558)], 24),
        ([(11110, 23679), (11152, 23620)], 12),
        ([(10045, 23869), (10269, 23848)], 10),
        ([(10569, 23872), (10712, 23908)], 11),
        ([(11253, 23804), (11358, 23763)], 11),
        ([(11459, 23735), (11554, 23727)], 10),
    ]
    for points, width in beds:
        edge = LineString(points).buffer(width)
        fill(edge, (152, 143, 116))
        fill(edge.buffer(-3), (174, 185, 142))


def paving(crop, land, shores, parks):
    bounds = crop.bounds(4)
    image = np.empty((*crop.shape, 3), dtype="uint8")
    visible_land = [shape for shape in land if shape.intersects(bounds)]
    if not visible_land:
        image[:] = WATER
        return image, np.full(crop.shape, 255, dtype="uint8")
    waterfront = not any(shape.contains(bounds) for shape in visible_land)
    water = np.zeros(crop.shape, dtype="uint8")
    if waterfront:
        water.fill(255)
        for shape in visible_land:
            crop.polygon(water, shape, 0)
    image[:] = PAVING
    # The grid follows metres on the ground and keeps its phase across the map.
    e0, n0 = crop.lo - 12
    e1, n1 = crop.hi + 12
    for slope in (-1, 1):
        corners = [n - slope * e for e in (e0, e1) for n in (n0, n1)]
        lo, hi = math.floor(min(corners) / 4.5), math.ceil(max(corners) / 4.5)
        for i in range(lo, hi):
            bias = i * 4.5
            crop.line(
                image,
                [(e0, slope * e0 + bias), (e1, slope * e1 + bias)],
                JOINT,
                crop.scale,
            )
    if waterfront:
        image[water != 0] = WATER
    paint_parks(crop, image, parks)
    paint_ferry_plazas(crop, image)
    if waterfront:
        for shore in shores:
            if shore.intersects(bounds):
                crop.line(image, shore.coords, (111, 144, 145), 2 * crop.scale)
    return image, water


LANE_VECTORS = {
    "Northbound": np.array([0, 1]),
    "Southbound": np.array([0, -1]),
    "Eastbound": np.array([1, 0]),
    "Westbound": np.array([-1, 0]),
}


def transit_lanes(lanes):
    # The inventory describes direction and street-center geometry. Center the
    # red bands in the corresponding side of the street and clip to asphalt.
    for _, direction, points in lanes:
        if len(points) < 2:
            continue
        line = LineString(points)
        if not line.length:
            continue
        if direction == "Both":
            offsets = (-1.75, 1.75)
        elif direction in LANE_VECTORS:
            head = np.array(line.coords[-1]) - line.coords[0]
            offsets = (-1.75 if head @ LANE_VECTORS[direction] >= 0 else 1.75,)
        else:
            offsets = (0,)
        for offset in offsets:
            yield line.offset_curve(offset).buffer(1.45, cap_style="flat")


def ground(x0, y0, width, height, scale=2):
    """Render a z0 pixel crop at an integer scale. Water pixels are marked 255.

    Tree records give absolute z0 x and y coordinates and diameter in inches.
    """
    cv2.setNumThreads(1)
    projection, city_roads, road_index, land, shores, parks, lanes, trees = load_city()
    crop = Crop(projection, x0, y0, width, height, scale)
    image, water = paving(crop, land, shores, parks)
    nearby = [city_roads[i] for i in sorted(road_index.query(crop.bounds(37)))]
    if nearby:
        road_area = union_all([road.area for road in nearby])
        road_area = road_area.buffer(2.5, quad_segs=6).buffer(-2.5, quad_segs=6)
        for extra, color in [
            (3.4, (171, 162, 148)),
            (3.2, (237, 223, 199)),
            (0.6, (255, 249, 225)),
            (0.3, (95, 102, 109)),
            (0, ASPHALT),
        ]:
            region = road_area.buffer(extra, quad_segs=6) if extra else road_area
            crop.polygon(image, region, color)
        bounds = crop.bounds(4)
        for lane in lanes:
            if lane.intersects(bounds):
                crop.polygon(image, lane.intersection(road_area), RED)
        for road in nearby:
            road.markings(crop, image)
    tree_x, tree_y = trees[:, :2].T
    # Include trees whose crowns can overhang the crop and whose trunks are outside.
    visible = (
        (tree_x >= x0 - 100)
        & (tree_x <= x0 + width + 100)
        & (tree_y >= y0 - 100)
        & (tree_y <= y0 + height + 100)
    )
    return (
        crop.output(image),
        crop.output(water),
        [tuple(row) for row in trees[visible].tolist()],
    )
