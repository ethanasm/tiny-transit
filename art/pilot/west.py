"""Duboce, Church and the Davies campus, drawn from the local corridor surveys.

Street corners fix the axes, the survey tiles fix the larger footprints and
the parcel fronts fill holes in the elevation contours. Heights for inferred
roofs, the cars and the paint on the schoolyard are illustrative.
"""

from functools import lru_cache

import cv2
import numpy as np
from shapely import Point, Polygon, STRtree, make_valid, union_all

from blocks import SCALE, catalog
from city import load_city
from lidar import A, B, K
from parcels import lots
from plazas import PLAZA
from render import WINDOW
from salesforce import paste
from surfaces import grade

# Metres east and south along the Mission grid from Church and Duboce.
# The other survey control point is Church and Reservoir.
ORIGIN = np.linalg.solve(A, [11290, 5791] - B)
SOUTH = np.linalg.solve(A, [-405, -243])
SOUTH /= np.linalg.norm(SOUTH)
AXES = np.stack([[-SOUTH[1], SOUTH[0]], SOUTH])
SHOP, DECK, HOSPITAL = -3, -6, -9
DECK_HEIGHT = 6.6
STORE = [(22, 17), (123, 17), (123, 58), (98, 75), (22, 75)]
GARAGE = [(-448, 36), (-404, 36), (-404, 156), (-448, 156)]


def world(points):
    return ORIGIN + np.asarray(points) @ AXES


def rect(x, y, w, h):
    return [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]


def near(view):
    return (
        view.x < 13100
        and view.x + view.w / view.s > 7750
        and view.y < 6630
        and view.y + view.h / view.s > 2600
    )


@lru_cache(maxsize=1)
def missing_houses():
    # Restrict inferred roofs to the blocks where aerial samples show
    # continuous houses along the street but the contours are missing.
    areas = union_all(
        [
            Polygon(world(rect(-291, 6, 87, 178))),  # Walter to Sanchez
            Polygon(world(rect(-389, 284, 187, 80))),  # Henry to 15th
            Polygon(world([(-365, 539), (-201, 395), (-201, 541)])),  # below Market
            Polygon(world(rect(-94, 6, 82, 176))),  # Belcher to Church
        ]
    )
    parcels = lots()
    source = catalog()[0][0]
    buildings = STRtree([make_valid(Polygon(r[0], r[1:])) for _, _, r in source])
    _, roads, streets, *_ = load_city()
    houses = []
    for i in sorted(parcels.query(areas, predicate="intersects")):
        lot = parcels.geometries[i]
        if not (110 < lot.area < 2000 and areas.contains(lot.centroid)):
            continue
        # The short end nearest a street is the front. Leave the back garden
        # and reject parking, corner slivers and already occupied lots.
        corners = np.array(lot.minimum_rotated_rectangle.exterior.coords[:-1])
        lengths = np.linalg.norm(corners - np.roll(corners, 1, axis=0), axis=1)
        if min(lengths) < 5 or min(lengths) > 47 or max(lengths) < 15:
            continue
        nearby = streets.query(lot.buffer(20))
        if not len(nearby):
            continue
        pavement = union_all([roads[j].area for j in nearby])
        first = np.argmin(lengths)
        corners = np.roll(corners, -first, axis=0)
        face = Point((corners[0] + corners[3]) / 2)
        rear = Point((corners[1] + corners[2]) / 2)
        if pavement.distance(face) > pavement.distance(rear):
            corners = np.roll(corners, 2, axis=0)
        direction = (corners[1] - corners[0]) / max(lengths)
        inset = 0.5 + (i * 13 % 5) / 5
        front = corners[[0, 3]] + inset * direction
        back = corners[[0, 3]] + (0.52 + i * 7 % 26 / 100) * max(lengths) * direction
        footprint = (
            Polygon([*front, *back[::-1]])
            .intersection(lot)
            .buffer(-0.14, join_style="mitre")
        )
        if (
            footprint.geom_type != "Polygon"
            or footprint.area < 63
            or footprint.distance(pavement) < 1.1
        ):
            continue
        neighbours = buildings.geometries[buildings.query(footprint)]
        if (
            sum(b.intersection(footprint).area for b in neighbours)
            > footprint.area * 0.18
        ):
            continue
        z = [8.2, 10.7, 9.6, 11.8, 8.8][i % 5]
        houses.append((int(i) + 1, z, [list(footprint.exterior.coords)[:-1]]))
    return houses


def prepare(view):
    if not near(view):
        return

    # The long supermarket roof was broken into three disconnected pieces.
    # Keep other surveyed structures and dress the existing hospital wings.
    def replaced(points):
        u, v = (np.mean(points, axis=0) - ORIGIN) @ AXES.T
        return (9 < u < 148 and 14 < v < 84) or (9 < u < 69 and 135 < v < 181)

    view.data["equipment"] = [
        row for row in view.data["equipment"] if not replaced(row[2])
    ]
    solids = []
    for g, z, rings in view.data["solids"]:
        u, v = (np.mean(rings[0], axis=0) - ORIGIN) @ AXES.T
        if replaced(rings[0]):
            continue
        if -539 < u < -448 and 5 < v < 169:
            g = HOSPITAL
        solids.append((g, z, rings))
    view.data["solids"] = solids

    def add(g, z, region):
        ring = np.asarray(region)
        pixels = ring @ A.T + B
        a, b = pixels.min(axis=0)
        c, d = pixels.max(axis=0)
        if (
            a < view.x + view.w / view.s
            and c + 2 * z > view.x
            and b - K * z < view.y + view.h / view.s
            and d + 2 * z > view.y
        ):
            solids.append((g, z, [ring.tolist()]))

    for g, z, rings in missing_houses():
        add(g, z, rings[0])
    add(SHOP, 8.1, world(STORE))
    add(SHOP, 5.6, world(rect(14, 30, 9, 37)))
    add(DECK, DECK_HEIGHT, world(GARAGE))
    # Complete the podium and two stepped wings on the 14th Street side.
    add(HOSPITAL, 9.5, world(rect(-518, 74, 68, 82)))
    add(HOSPITAL, 21.2, world(rect(-514, 99, 64, 24)))
    add(HOSPITAL, 17.5, world(rect(-510, 140, 39, 17)))
    for x, y, w, h in [
        (94, 23, 8, 9),
        (106, 28, 6, 8),
        (93, 50, 12, 5),
        (110, 46, 4, 7),
        (32, 60, 8, 4),
        (62, 33, 9, 5),
    ]:
        view.data["equipment"].append((8.1, 1.5, world(rect(x, y, w, h))))
    for x in [-491, -477, -463]:
        view.data["equipment"].append((21.2, 2.4, world(rect(x, 108, 10, 5))))


def facade(view, y, x, elev, t, length, z, g, light, graded=True):
    """Wide supermarket glazing, concrete parking decks and ribbon windows."""
    a = t * max(1, round(length / 4.2)) % 1
    b = elev * max(1, round(z / 3.5)) / z % 1
    rgb = np.empty((len(y), 3), "f")
    rgb[:] = (245, 234, 207)
    if g == SHOP:
        door = ((t > 0.12) & (t < 0.88)) | (z < 6)
        glass = door & (elev > 0.45) & (elev < 4.1) & (a > 0.06)
        rgb[~door] = (205, 147, 103)
        rgb[(elev > 4.2) & (elev < 5.4)] = (194, 57, 44)
        rgb[(elev > 4.05) & (elev < 4.35)] = (112, 45, 42)
        rgb[glass] = (84, 154, 172)
        rgb[glass & (a > 0.45) & (a < 0.5)] = (215, 221, 211)
    elif g == DECK:
        glass = np.zeros(len(y), bool)
        rgb[(b < 0.64) & (a > 0.09)] = (62, 79, 91)
        rgb[b > 0.9] = (156, 163, 160)
    else:
        glass = (b > 0.2) & (b < 0.8) & (a > 0.07)
        rgb[glass] = (101, 155, 176)
        rgb[glass & (a < 0.5)] *= 0.84
        rgb[b < 0.09] = (156, 180, 183)
    view.kind[y[glass], x[glass]] = WINDOW
    color = np.clip(rgb * light, 0, 255)
    view.image[y, x] = grade(color) if graded else color


# Draw in the same local street coordinates as the buildings. The mask keeps
# every stripe and wheel within the paved area, even at the Market diagonals.
ASPHALT = (122, 123, 125)
PAINT = (238, 234, 216)
CARS = [
    (238, 238, 234),
    (63, 77, 91),
    (182, 198, 205),
    (50, 95, 137),
    (220, 80, 55),
    (221, 229, 228),
    (87, 143, 142),
    (245, 197, 92),
]


class Plan:
    def __init__(self, outline, z=0):
        self.z = z
        xy = world(outline) @ A.T + B - [0, K * z]
        self.origin = np.floor(xy.min(axis=0)) - 1
        w, h = (np.ceil(xy.max(axis=0)) - self.origin + 1).astype(int) * SCALE
        self.image = np.full((h, w, 3), ASPHALT, "uint8")
        self.mask = np.zeros((h, w), "uint8")
        cv2.fillPoly(self.mask, [self.points(outline)], 1)
        self.line(outline, (99, 108, 118), 5, True)

    def points(self, uv):
        xy = world(uv) @ A.T + B - [0, K * self.z]
        return np.rint((xy - self.origin) * SCALE).astype("int32")

    def fill(self, shape, color):
        cv2.fillPoly(self.image, [self.points(shape)], color)

    def line(self, shape, color=PAINT, width=1, closed=False):
        cv2.polylines(
            self.image, [self.points(shape)], closed, color, width, cv2.LINE_AA
        )

    def row(self, x, y, count, across=False):
        """One row of stalls, rotated a quarter-turn for double-loaded aisles."""

        def slot(u, v, w, h, color):
            self.fill(
                rect(x + v, y + u, h, w) if across else rect(x + u, y + v, w, h), color
            )

        rng = np.random.default_rng(round(abs(x) * 120 + y))
        for i in range(count):
            u = i * 2.8
            slot(u, 0, 2.8, 5.5, (126, 134, 141))
            slot(u, 0, 0.09, 5.5, PAINT)
            if rng.random() < 0.32:
                continue
            color = CARS[rng.integers(len(CARS))]
            v = rng.uniform(0.35, 0.75)
            slot(u + 0.19, v - 0.18, 2.18, 4.66, (66, 75, 85))
            slot(u + 0.45, v, 1.9, 4.25, color)
            slot(u + 0.54, v + 0.81, 1.72, 2.7, (57, 79, 98))
            slot(u + 0.59, v + 1.4, 1.61, 1.53, color)
            slot(u + 0.61, v + 0.1, 1.58, 0.17, (238, 230, 198))
        slot(2.8 * count, 0, 0.09, 5.5, PAINT)

    def paste(self, view):
        paste(view, self.image, self.mask, *self.origin, self.z, PLAZA)


@lru_cache(maxsize=1)
def surfaces():
    # Safeway has two triangular lots, on opposite sides of Reservoir.
    north = Plan([(124, 17), (210, 17), (134, 80), (103, 80), (103, 74), (124, 60)])
    south = Plan([(13, 95), (117, 95), (13, 178)])
    # Back-to-back stalls separated by six-metre driving aisles.
    for v, count in [(18, 24), (30, 19), (36, 17), (48, 11), (54, 8)]:
        north.row(130, v, count)
    for v, count in [
        (98, 29),
        (110, 24),
        (116, 21),
        (128, 16),
        (134, 13),
        (146, 8),
        (152, 5),
    ]:
        south.row(19, v, count)
    north.row(110, 73, 8)
    for plan, x, y in [
        (north, 130, 30),
        (south, 19, 110),
        (south, 19, 128),
        (south, 19, 146),
    ]:
        island = rect(x - 3, y, 2.7, 11)
        plan.fill(island, (133, 169, 93))
        plan.line(island, PAINT, 3, True)
        for v in [y + 2, y + 5, y + 8]:
            plan.fill(rect(x - 2.7, v, 2, 1.7), (75, 128, 77))
    for y in range(20, 59, 2):
        north.fill(rect(125, y, 2, 1), PAINT)
    # Davies parking deck with a marked central pedestrian aisle.
    deck = Plan(rect(-447, 37, 42, 118), DECK_HEIGHT)
    for u in [-445, -433, -424, -412]:
        deck.row(u, 40, 39, True)
    for v in range(40, 150, 3):
        deck.fill(rect(-427, v, 1, 0.45), PAINT)
    drive = Plan(rect(-514, 161, 108, 21))
    drive.row(-486, 164, 27)
    drive.row(-486, 175, 27)
    # Everett Middle School. Preserve the open yard between the two wings.
    yard = Plan(rect(-147, 595, 69, 106))
    yard.fill(rect(-144, 595, 16, 99), (130, 167, 102))
    yard.line(rect(-142, 597, 12, 95), PAINT, 2, True)
    for v in [597, 630, 663]:
        yard.fill(rect(-124, v - 1, 41, 31), (114, 150, 163))
        for u in [-121, -103]:
            yard.line(rect(u, v, 15, 28), PAINT, 2, True)
            yard.line([(u, v + 14), (u + 15, v + 14)], PAINT, 2)
            for y in [v, v + 23]:
                key = rect(u + 5, y, 5, 5)
                yard.fill(key, (83, 119, 146))
                yard.line(key, PAINT, 2, True)
            angles = np.linspace(0, 2 * np.pi, 32)
            yard.line(
                np.stack(
                    [u + 7.5 + 2 * np.sin(angles), v + 14 + 2 * np.cos(angles)], axis=1
                ),
                PAINT,
                2,
            )
    parking = Plan(rect(-154, 705, 72, 12))
    parking.row(-152, 711, 24)
    chula = Plan(rect(56, 605, 56, 22))
    chula.row(58, 607, 18)
    chula.row(58, 620, 18)
    return north, south, deck, drive, yard, parking, chula


def landmark(view):
    if near(view):
        for plan in surfaces():
            plan.paste(view)
