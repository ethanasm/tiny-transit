"""Draw the whole city in one continuous plane, then slice it into web and iPhone tiles."""

import json
import random
from collections import defaultdict

import cv2 as cv
import numpy as np
from geometry import INPUT, OUT, H, W, height, project
from scipy.interpolate import CubicSpline
from shapely.geometry import box, shape

S = 8
SIZE = (H * S, W * S)
AA = cv.LINE_AA
rng = random.Random(511)
LIMIT = box(-122.526, 37.698, -122.3399, 37.841)


def read(name):
    return json.loads((INPUT / (name + ".json")).read_bytes())


def points(coords):
    return np.rint(project(coords) * S).astype(np.int32)


def pieces(g):
    return getattr(g, "geoms", [g])


def regions(g):
    for p in pieces(g.intersection(LIMIT)):
        if p.geom_type == "Polygon" and not p.is_empty:
            yield points(p.simplify(0.000012).segmentize(0.00035).exterior.coords)


def polygon(img, pts, color):
    cv.fillPoly(img, [pts], color, AA)


def stroke(img, pts, color, w=1, close=False):
    cv.polylines(img, [pts], close, color, w, AA)


def relief():
    # Invert the vertical displacement to illuminate the same slopes the streets climb.
    y, x = np.mgrid[:H, :W].astype(np.float32)
    h = height(x, y)
    for _ in range(4):
        h = height(x, y + 0.125 * h)
    dy, dx = np.gradient(h)
    light = np.clip(0.85 * dx + 0.47 * dy, -2.4, 2.4)
    shade = np.maximum(light, 0) * 10 + np.minimum(light, 0) * 23 - h / 24
    shade -= np.maximum(0, 1 - abs((h + 12.5) % 25 - 12.5) / 1.4) * (h > 22) * 11
    return cv.resize(shade, SIZE[::-1], interpolation=cv.INTER_CUBIC)


def shoreline(img):
    img[:] = np.linspace([145, 207, 217], [96, 168, 193], SIZE[0])[:, None, :]
    for y in range(0, SIZE[0], 99):
        for x in range(rng.randint(0, 163), SIZE[1], 179):
            wave = np.array(
                [[x, y], [x + 11, y - 3], [x + 24, y], [x + 33, y - 2]], np.int32
            )
            stroke(img, wave, (166, 213, 220), 2)
    for f in read("counties")["features"]:
        if f["id"] in ("06041", "06081"):
            for p in regions(shape(f["geometry"])):
                if f["id"] == "06081":
                    p[p[:, 1] > 1065 * S, 1] = SIZE[0] + 20
                stroke(img, p, (183, 218, 215), 26, True)
                polygon(img, p, (207, 216, 198))
    # Ground displacement can pull the lower edge of the cropped peninsula
    # up into view. Continue San Mateo County to the bottom of the frame.
    cv.rectangle(img, (300 * S, 1050 * S), (875 * S, H * S), (207, 216, 198), -1)
    land = np.zeros(SIZE, "uint8")
    for p in regions(shape(read("land")[0]["the_geom"])):
        stroke(img, p, (156, 214, 217), 62, True)
        stroke(img, p + [0, 14], (62, 110, 127), 16, True)
        stroke(img, p, (255, 239, 192), 16, True)
        polygon(img, p, (239, 224, 196))
        polygon(land, p, 255)
    return land


def landuse(img):
    groups = defaultdict(list)
    for r in read("parks"):
        if "shape" in r:
            groups["park"].extend(regions(shape(r["shape"])))
    for area in read("survey")["elements"]:
        coords = [(p["lon"], p["lat"]) for p in area["geometry"]]
        tags = area["tags"]
        if tags.get("railway") == "rail":
            if "tunnel" not in tags:
                groups["rail"].append(points(coords))
        elif coords[0] == coords[-1]:
            kind = next(
                (
                    tags[k]
                    for k in ("amenity", "natural", "leisure", "landuse")
                    if k in tags
                ),
                "grass",
            )
            groups[kind].append(points(coords))
    # The Presidio and Lands End include federal land outside the city parks survey.
    for coords in [
        [
            (-122.485, 37.790),
            (-122.473, 37.790),
            (-122.471, 37.786),
            (-122.46, 37.786),
            (-122.459, 37.791),
            (-122.447, 37.791),
            (-122.447, 37.802),
            (-122.454, 37.805),
            (-122.478, 37.812),
            (-122.489, 37.797),
        ],
        [(-122.514, 37.776), (-122.51, 37.776), (-122.505, 37.79), (-122.512, 37.791)],
    ]:
        groups["park"].append(points(coords))
    for lake in read("lakes"):
        g = shape(lake)
        # Use the more detailed DataSF shoreline for the bay and ocean.
        if g.area < 0.001 and not (
            -122.486 < g.centroid.x < -122.481 and 37.748 < g.centroid.y < 37.752
        ):
            for part in pieces(g):
                for pt in regions(part):
                    groups["water"].append(pt)
    wooded = np.zeros(SIZE, "uint8")
    for name in ("park", "golf_course", "grass", "cemetery", "garden", "wood"):
        for p in groups[name]:
            polygon(
                img, p, rng.choice([(165, 194, 115), (174, 201, 137), (161, 193, 124)])
            )
            polygon(wooded, p, 255)
    for kind in ("pitch", "water", "parking"):
        for p in groups[kind]:
            polygon(wooded, p, 0)
            if kind == "parking":
                polygon(img, p, (179, 174, 161))
                stroke(img, p, (142, 142, 138), 1, True)
                x, y, w, h = cv.boundingRect(p)
                if 16 < min(w, h) and max(w, h) < 800:
                    for j in range(y + 5, y + h - 3, 10):
                        for i in range(x + 3, x + w - 2, 3):
                            if cv.pointPolygonTest(p, (i, j), True) > 2.5:
                                cv.line(
                                    img, (i, j - 2), (i, j + 2), (236, 230, 210), 1, AA
                                )
            elif kind == "pitch":
                polygon(img, p, (130, 176, 98))
                stroke(img, p, (229, 235, 192), 1, True)
            else:
                polygon(img, p, (115, 187, 199))
                stroke(img, p, (92, 150, 157), 3, True)
    for lake in read("lakes"):
        for part in pieces(shape(lake)):
            if part.area < 0.001:
                for ring in part.interiors:
                    p = points(ring.coords)
                    polygon(img, p, (163, 198, 122))
                    polygon(wooded, p, 255)
    for _ in range(295000):
        x, y = rng.randrange(SIZE[1]), rng.randrange(SIZE[0])
        if not wooded[y, x]:
            continue
        r = rng.randrange(3, 9)
        cv.circle(img, (x + 3, y + 4), r, (114, 151, 88), -1, AA)
        cv.circle(
            img,
            (x, y),
            r,
            rng.choice([(82, 140, 86), (100, 155, 75), (67, 138, 106)]),
            -1,
            AA,
        )
        cv.circle(img, (x - 1, y - 2), r // 2, (131, 173, 92), -1, AA)
    for p in groups["rail"]:
        stroke(img, p, (94, 97, 101), 2)


MAJOR = {
    "VAN NESS",
    "MARKET",
    "GEARY",
    "19TH",
    "LOMBARD",
    "FELL",
    "OAK",
    "SUNSET",
    "MISSION",
    "SLOAT",
    "03RD",
    "CALIFORNIA",
    "LINCOLN",
    "FULTON",
    "THE EMBARCADERO",
    "KING",
    "BROADWAY",
}


def streets(img):
    roads = defaultdict(list)
    for s in read("streets"):
        k = s["layer"]
        if k.startswith("PAPER") or not s.get("line") or k == "PSEUDO":
            continue
        for part in pieces(shape(s["line"])):
            if part.geom_type != "LineString":
                continue
            p = points(part.segmentize(0.00032).coords)
            if k == "FREEWAYS":
                roads[
                    "ramps" if s["street"].endswith((" ON", " OFF")) else "decks"
                ].append(p)
            else:
                roads[
                    "major"
                    if s["street"] in MAJOR
                    else "side"
                    if k.startswith("STREETS")
                    else "path"
                ].append(p)
    styles = [("path", 4), ("side", 8), ("major", 13)]
    for kind, w in styles:
        cv.polylines(img, roads[kind], False, (206, 191, 169), w + 4, AA)
    for kind, w in styles:
        cv.polylines(img, roads[kind], False, (255, 249, 231), w, AA)
    cv.polylines(img, roads["major"], False, (210, 197, 171), 2, AA)
    return roads


def buildings(img):
    packed = np.load(INPUT / "footprints.npz")
    levels = packed["levels"]
    paths = np.split(
        np.rint(packed["points"] * S).astype(np.int32), packed["ends"][:-1]
    )
    walls = [
        (132, 146, 153),
        (172, 133, 108),
        (158, 158, 147),
        (142, 152, 141),
        (179, 154, 123),
    ]
    roofs = [
        (245, 235, 209),
        (233, 220, 201),
        (253, 247, 229),
        (214, 211, 202),
        (231, 233, 223),
    ]
    buildings = []
    for i in sorted(range(len(paths)), key=lambda i: paths[i][0, 1]):
        p = cv.approxPolyDP(paths[i], 0.7, True).reshape(-1, 2)
        if len(p) < 3 or cv.contourArea(p) < 9:
            continue
        h = int(np.clip(levels[i] * 0.46, 2, 111))
        x, y, w, d = cv.boundingRect(p)
        if w > 570 or d > 570:
            continue
        buildings.append((p, x, y, w, d, h))
        polygon(img, p + [h // 2 + 1, 2], (187, 177, 157))
    for p, x, y, w, d, h in buildings:
        top = p - np.int32([0, h])
        tall = h > 13
        wall = (96, 131, 152) if tall else rng.choice(walls)
        roof = rng.choice(roofs)
        if h > 4:
            for a, b in zip(p, np.roll(p, -1, axis=0)):
                q = np.array([a, b, b - [0, h], a - [0, h]], np.int32)
                shade = -14 if (b[0] - a[0]) * (b[1] - a[1]) < 0 else 5
                polygon(img, q, tuple(c + shade for c in wall))
            if tall:
                for j in range(2, h, 4):
                    stroke(img, p - [0, j], (177, 200, 207), 1, True)
                for a, b in zip(p, np.roll(p, -1, axis=0)):
                    for i in range(0, int(np.linalg.norm(a - b)), 5):
                        x0, y0 = np.int32(
                            a + (b - a) * i / max(1, np.linalg.norm(a - b))
                        )
                        cv.line(img, (x0, y0), (x0, y0 - h), (165, 189, 196), 1, AA)
        else:
            stroke(img, p, wall, h, True)
        polygon(img, top, roof)
        stroke(img, top, (155, 150, 139) if not tall else (91, 111, 125), 1, True)
        if w >= 14 and d >= 13:
            for _ in range(min(12, w * d // 360 + 1)):
                i = rng.randrange(x + 3, x + w - 3)
                j = rng.randrange(y - h + 3, y - h + d - 3)
                if cv.pointPolygonTest(top.astype(np.int32), (i, j), True) > 3:
                    cv.rectangle(img, (i - 1, j), (i + 2, j + 2), (151, 155, 149), -1)
                    cv.rectangle(
                        img, (i - 2, j - 1), (i + 1, j + 1), (251, 248, 230), -1
                    )


def decks(img, roads):
    # Parallel carriageways of the same freeway share a shadow and edge.
    styles = [("ramps", 6), ("decks", 10)]
    for kind, w in styles:
        for p in roads[kind]:
            stroke(img, p + [6, 7], (122, 122, 111), w + 5)
            for x, y in p[1:-1:3]:
                cv.line(img, (x, y), (x + 2, y + 9), (91, 103, 111), 4)
    for kind, w in styles:
        for color, extra in [
            ((68, 82, 95), 5),
            ((238, 225, 193), 3),
            ((105, 120, 134), 0),
        ]:
            cv.polylines(img, roads[kind], False, color, w + extra, AA)
        if kind == "decks":
            cv.polylines(img, roads[kind], False, (224, 212, 177), 1, AA)
    # The street survey ends at the west and east spans of the bridges.
    for a, b, golden in [
        ((-122.477, 37.808), (-122.4798, 37.826), True),
        ((-122.38813, 37.78856), (-122.36746, 37.80785), False),
        ((-122.36, 37.814), (-122.336, 37.819), False),
    ]:
        p = points([a, b])
        cable = (173, 65, 43) if golden else (61, 85, 106)
        stroke(img, p + [13, 20], (68, 138, 158), 19)
        stroke(img, p, cable, 21)
        stroke(img, p, (249, 238, 211), 16)
        stroke(img, p, (108, 124, 139), 12)
        stroke(img, p, (244, 220, 166), 2)
        d = p[1] - p[0]
        towers = (
            [0.25, 0.75]
            if golden
            else [0.14, 0.32, 0.66, 0.84]
            if a[0] < -0.38
            else [0.3]
        )
        u = np.array([d[1], -d[0]]) / np.linalg.norm(d) * 14
        for side in (-1, 1):
            start = 0
            for end in towers + [1]:
                t = np.linspace(0, 1, 55)
                h = 94 if golden else 67
                k = (t**2 if end < 1 else 0) + ((1 - t) ** 2 if start > 0 else 0)
                line = (
                    p[0]
                    + side * u
                    + np.outer(start + t * (end - start), d)
                    - np.outer(k, [0, h])
                )
                stroke(img, line.astype(np.int32), cable, 2)
                start = end
        for t in towers:
            base = p[0] + t * d
            u[0] = max(abs(u[0]), 11)
            h = 94 if golden else 67
            for side in (-1, 1):
                a = base + side * u
                stroke(img, np.int32([a, a - [0, h + 7]]), cable, 6)
                stroke(img, np.int32([a + [2, 0], a + [2, -h - 7]]), (253, 214, 177), 1)
            for y in range(27, h + 5, 20):
                stroke(img, np.int32([base - u, base + u]) - [0, y], cable, 4)


def landmarks(img):
    def draw(coords, fill, edge):
        p = points(coords)
        polygon(img, p, fill)
        stroke(img, p, edge, 2, True)
        return p

    # Elevated transit center, rooftop park and connection to the bridge ramps.
    bus = points(
        [
            (-122.3967, 37.7891),
            (-122.3959, 37.78845),
            (-122.3959, 37.7877),
            (-122.394, 37.78615),
            (-122.3929, 37.7853),
            (-122.392, 37.7854),
        ]
    )
    bus = np.rint(
        CubicSpline(np.arange(len(bus)), bus)(np.linspace(0, len(bus) - 1, 75))
    ).astype(np.int32)
    stroke(img, bus + [4, 6], (97, 104, 105), 11)
    stroke(img, bus, (236, 224, 206), 11)
    stroke(img, bus, (85, 98, 110), 7)
    p = draw(
        [
            (-122.3985, 37.7884),
            (-122.395, 37.7912),
            (-122.3945, 37.7908),
            (-122.3979, 37.788),
        ],
        (156, 196, 88),
        (245, 245, 222),
    )
    stroke(img, np.int32([(p[0] + p[-1]) / 2, (p[1] + p[2]) / 2]), (226, 215, 142), 3)
    # Garden paths, tree crowns and the tower above the west edge of the park.
    for i in range(6, 96, 4):
        c = (p[0] + p[-1]) * 0.5 * (1 - i / 100) + (p[1] + p[2]) * 0.5 * i / 100
        for side in (-1, 1):
            center = tuple(np.int32(c + side * np.array([9, 9])))
            cv.circle(img, center, rng.randint(4, 7), (76, 132, 73), -1, AA)
            cv.circle(img, center, 3, (127, 171, 81), -1, AA)
    x, y = points([(-122.39695, 37.7898)])[0]
    for j in range(151):
        radius = int(23 - 7 * (j / 150) ** 3)
        cv.ellipse(
            img,
            (x, y - j),
            (radius, 11),
            0,
            0,
            360,
            (89, 128, 153) if j % 4 else (191, 215, 220),
            -1,
            AA,
        )
    cv.ellipse(img, (x, y - 151), (16, 11), 0, 0, 360, (212, 227, 224), -1, AA)
    cv.ellipse(img, (x, y - 151), (10, 6), 0, 0, 360, (122, 144, 153), -1, AA)
    # King Street headhouse and covered platforms.
    for i in range(5):
        x, y = -122.39555 + i * 0.00017, 37.77669 - i * 0.000135
        p = points([(x, y), (x - 0.00155, y - 0.00122)])
        stroke(img, p, (81, 99, 110), 9)
        stroke(img, p, (238, 235, 221), 6)
    draw(
        [
            (-122.3958, 37.77677),
            (-122.39531, 37.77715),
            (-122.39424, 37.77629),
            (-122.39472, 37.7759),
        ],
        (244, 218, 173),
        (155, 114, 89),
    )
    # Keep the baseball diamond open, with a brick grandstand along the foul lines.
    x, y = points([(-122.38928, 37.77855)])[0]
    cv.ellipse(img, (x, y), (61, 56), 0, 0, 360, (158, 89, 68), -1, AA)
    cv.ellipse(img, (x, y), (54, 49), 0, 0, 360, (97, 120, 133), -1, AA)
    field = np.int32(
        [
            [x - 27, y + 29],
            [x - 42, y - 14],
            [x - 25, y - 39],
            [x + 7, y - 42],
            [x + 47, y - 12],
            [x + 39, y + 12],
            [x + 14, y + 33],
        ]
    )
    polygon(img, field, (131, 180, 86))
    stroke(img, field, (235, 221, 185), 2, True)
    diamond = np.int32([[x - 21, y + 20], [x - 19, y - 1], [x + 2, y + 1], [x, y + 22]])
    stroke(img, diamond, (211, 155, 95), 6, True)
    stroke(img, diamond, (255, 249, 221), 1, True)
    # Sutro Tower on the ridge.
    x, y = points([(-122.4528, 37.7552)])[0]
    for dx in (-28, 0, 28):
        p = np.int32([[x + dx, y], [x - dx * 0.55, y - 105], [x - dx * 0.55, y - 139]])
        stroke(img, p, (159, 62, 51), 5)
        stroke(img, p, (235, 141, 101), 2)
    for j in (22, 64, 105):
        cv.line(img, (x - 21, y - j), (x + 21, y - j), (255, 248, 228), 5, AA)


def save(img):
    for z in reversed(range(4)):
        if z < 3:
            img = cv.resize(img, (W * 2**z, H * 2**z), interpolation=cv.INTER_AREA)
        folder = OUT / f"z{z}"
        folder.mkdir(exist_ok=True)
        for y in range(0, img.shape[0], 512):
            for x in range(0, img.shape[1], 512):
                tile = img[y : y + 512, x : x + 512, ::-1]
                path = folder / f"{x // 512}_{y // 512}.jpg"
                if not cv.imwrite(str(path), tile, [cv.IMWRITE_JPEG_QUALITY, 89]):
                    raise OSError(path)
    if not cv.imwrite(
        str(OUT / "overview.jpg"), img[:, :, ::-1], [cv.IMWRITE_JPEG_QUALITY, 83]
    ):
        raise OSError(OUT)


def render():
    img = np.empty((*SIZE, 3), np.uint8)
    land = shoreline(img)
    coast = img.copy()
    print("coast", flush=True)
    landuse(img)
    roads = streets(img)
    print("roads", flush=True)
    buildings(img)
    print("buildings", flush=True)
    shade = relief()
    for y in range(0, SIZE[0], 256):
        rows = slice(y, y + 256)
        part = img[rows]
        part[:] = np.clip(part + shade[rows, :, None], 0, 255)
        water = land[rows] == 0
        part[water] = coast[rows][water]
    decks(img, roads)
    landmarks(img)
    save(img)


if __name__ == "__main__":
    render()
