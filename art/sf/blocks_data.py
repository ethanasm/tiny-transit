"""Bin survey features once for the high-resolution illustration.

Positions are in the full-size city plane. Keep complete, unclipped features
on either side of a tile boundary so dash phases and roof features agree.
"""

import gzip
import json
import math
from collections import defaultdict

import cv2 as cv
import numpy as np
from geometry import INPUT, ROOT, H, W, project
from shapely import box, make_valid, prepare
from shapely.geometry import shape
from shapely.ops import unary_union

S = 64
SIDE = 1024
PAD = 72
# Ids from the Market Street survey start here, above any OpenStreetMap way.
MARKET = 10**11
WIDTH, HEIGHT = W * S, H * S
BLOCKS = INPUT / "blocks"
LIMIT = box(-122.526, 37.699, -122.34, 37.84)
MAJOR = {
    "19TH",
    "03RD",
    "OCEAN",
    "SUNSET",
    "LOMBARD",
    "MISSION",
    "FULTON",
    "SLOAT",
    "CALIFORNIA",
    "GEARY",
    "KING",
    "PARK PRESIDIO",
    "FRANKLIN",
    "LINCOLN",
    "FELL",
    "OAK",
    "THE EMBARCADERO",
    "VAN NESS",
    "MARKET",
    "TARAVAL",
    "JUDAH",
    "GENEVA",
}


def read(name):
    return json.loads((INPUT / (name + ".json")).read_bytes())


def leafy(aerial, ring):
    """Whether the infrared photograph shows mostly leaves inside a footprint."""
    x, y, w, h = cv.boundingRect(ring // 8)
    if x < 0 or y < 0 or y + h > aerial.shape[0] or x + w > aerial.shape[1]:
        return False
    inside = np.zeros((h, w), "uint8")
    cv.fillPoly(inside, [ring // 8 - [x, y]], 1)
    red, _, _, near = aerial[y : y + h, x : x + w][inside > 0].astype("f").T
    return float(np.median((near - red) / (near + red + 1))) > 0.12


def points(coords):
    return np.rint(project(coords) * S).astype("int32")


def parts(g):
    return getattr(g, "geoms", [g])


def cells(x, y, w, h, pad=PAD):
    for row in range(
        max(0, (y - pad) // SIDE),
        min((HEIGHT + SIDE - 1) // SIDE, (y + h + pad) // SIDE + 1),
    ):
        for col in range(
            max(0, (x - pad) // SIDE),
            min((WIDTH + SIDE - 1) // SIDE, (x + w + pad) // SIDE + 1),
        ):
            yield col, row


class Index:
    def __init__(self):
        self.rows = defaultdict(lambda: defaultdict(list))

    def add(self, k, p, *attrs, rise=0, shadow=0, margin=0):
        x, y, w, h = cv.boundingRect(p)
        item = [p.tolist(), *attrs]
        for key in cells(x, y - rise, w + shadow, h + rise + shadow, PAD + margin):
            self.rows[key][k].append(item)

    def coast(self):
        from fringe import MARIN_CELLS, marin
        from shapely.geometry import Polygon

        geoms = []
        context = [
            shape(f["geometry"])
            for f in read("counties")["features"]
            if f["id"] == "06081"
        ]
        domain = unary_union(
            [shape(read("land")[0]["the_geom"]), *context, *marin(self)]
        )
        # The city and San Mateo County outlines leave a sliver between them.
        line = box(-122.51, 37.706, -122.39, 37.711)
        domain = domain.union(domain.buffer(2e-4).buffer(-2e-4).intersection(line))
        # The southern crop is the map frame, not coastline. Allow for
        # displacement at altitude so the peninsula continues to the frame.
        for g in parts(domain.intersection(box(-122.53, 37.691, -122.337, 37.845))):
            if g.geom_type == "Polygon" and g.area > 1e-9:
                shape2 = make_valid(
                    Polygon(
                        points(g.simplify(0.000005).segmentize(0.0003).exterior.coords)
                    )
                )
                geoms.extend(i for i in parts(shape2) if i.geom_type == "Polygon")
        shore = unary_union(geoms)
        prepare(shore)
        for key in cells(0, 0, WIDTH, HEIGHT):
            x, y = np.multiply(key, SIDE)
            clip = box(
                x - PAD - 120, y - PAD - 120, x + SIDE + PAD + 120, y + SIDE + PAD + 120
            )
            if not shore.intersects(clip):
                continue
            if shore.contains(clip):
                self.rows[key]["solid"] = True
                continue
            for p in parts(shore.intersection(clip)):
                if p.geom_type == "Polygon" and p.area > 0:
                    self.rows[key]["coast"].append(
                        [np.rint(p.exterior.coords).astype(int).tolist()]
                    )
        self.land = set(self.rows)
        # Keep the tidal rocks, piers and adjacent water together through
        # the sparse pyramid. Include offshore features beyond the land mask.
        self.land.update(MARIN_CELLS)
        # Include both Bay Bridge spans and the Golden Gate over water.
        from downtown import BAY, EAST, GATE

        for a, b in (GATE, BAY, EAST):
            for u, v in np.linspace(a, b, 80):
                self.land.update(cells(int(u) - 275, int(v) - 830, 550, 1120))

    def parks(self):
        def region(g, name):
            for p in parts(make_valid(g).intersection(LIMIT)):
                if p.geom_type == "Polygon" and not p.is_empty:
                    self.add(
                        name,
                        points(
                            p.simplify(0.000005).segmentize(0.00032).exterior.coords
                        ),
                    )

        for r in read("parks"):
            if "shape" in r:
                region(shape(r["shape"]), "park")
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
            [
                (-122.514, 37.776),
                (-122.51, 37.776),
                (-122.505, 37.79),
                (-122.512, 37.791),
            ],
        ]:
            self.add("park", points(coords))
        for e in read("survey")["elements"]:
            tags = e["tags"]
            coords = [(q["lon"], q["lat"]) for q in e["geometry"]]
            if tags.get("railway") == "rail" and "tunnel" not in tags:
                self.add("rail", points(coords))
            elif coords[0] == coords[-1]:
                kind = next(
                    (
                        tags[k]
                        for k in ("amenity", "natural", "leisure", "landuse")
                        if k in tags
                    ),
                    "grass",
                )
                self.add(kind, points(coords), tags.get("sport", ""))
        # Lake Merced has narrow wooded spits that disappear in the Census
        # generalization. Use the detailed multi-basin shoreline instead.
        import osmium

        data = osmium.FileProcessor(INPUT / "complete.pbf").with_areas()
        basins = []
        for area in data.with_filter(osmium.filter.EntityFilter(osmium.osm.AREA)):
            if (
                area.tags.get("name") == "Lake Merced"
                and area.tags.get("natural") == "water"
            ):
                for ring in area.outer_rings():
                    basin = shape(
                        {
                            "type": "Polygon",
                            "coordinates": [[(node.lon, node.lat) for node in ring]],
                        }
                    )
                    basins.append(basin)
                    region(basin, "water")
        for lake in read("lakes"):
            g = shape(lake)
            if any(basin.intersects(g) for basin in basins):
                continue
            if g.area < 0.001 and not (
                -122.486 < g.centroid.x < -122.481 and 37.748 < g.centroid.y < 37.752
            ):
                region(g, "water")
                for part in parts(g):
                    for ring in part.interiors:
                        self.add("islands", points(ring.coords))

    def streets(self):
        # Estimate the width of each street from the middle of its surveyed curb sections.
        curbs = defaultdict(list)
        for src in ("curbs", "curbs250000", "curbs500000", "curbs750000"):
            for r in read(src):
                if not r.get("shape"):
                    continue
                path = r["shape"]["coordinates"]
                if r["shape"]["type"] == "LineString" and path:
                    curbs[r["street_cnn"]].append(path[len(path) // 2])
        for r in read("roads"):
            k = r["layer"]
            if k.startswith("PAPER") or k == "PSEUDO" or not r.get("line"):
                continue
            name = r.get("street", "")
            for line in parts(shape(r["line"])):
                if line.geom_type != "LineString":
                    continue
                p = points(line.segmentize(0.00030).coords)
                if k == "FREEWAYS":
                    continue
                major = name in MAJOR
                width = 82 if major else 56 if k.startswith("STREETS") else 32
                samples = curbs.get(r.get("cnn"))
                if samples and k == "STREETS":
                    ds = [
                        abs(cv.pointPolygonTest(p, tuple(map(float, q)), True))
                        for q in points(samples)
                    ]
                    ds = [d for d in ds if 15 < d < 86]
                    if ds:
                        width = int(
                            np.clip(
                                np.median(ds) * 2,
                                54 if major else 31,
                                114 if major else 88,
                            )
                        )
                if name in ("KING", "THE EMBARCADERO"):
                    width = 68
                if name == "MARKET":
                    width = 110
                self.add(
                    "road",
                    p,
                    width,
                    r.get("oneway", "B") == "B",
                    major,
                    name,
                    margin=100,
                )
        for a in read("redlanes"):
            for line in parts(shape(a["shape"])):
                if line.geom_type == "LineString":
                    self.add("transit", points(line.segmentize(0.00030).coords))
        for a in read("crossings"):
            if "shape" in a:
                p = points([a["shape"]["coordinates"]])
                self.add("crossing", p, margin=80)
        trees = read("trees")
        xy = points([(float(t["longitude"]), float(t["latitude"])) for t in trees])
        for t, q in zip(trees, xy):
            d = float(t.get("mapdbh") or 9)
            self.add("trees", q[None], int(np.clip(9 + 0.44 * d, 10, 23)), margin=80)

    def buildings(self):
        # Near Market Street use the finished buildings of that map: surveyed
        # walls, stepped roofs and measured colours.
        with gzip.open(ROOT / "art/pilot/corridor.json.gz") as source:
            scene = json.load(source)
        o = scene["city"]["origin"]
        central = np.zeros((HEIGHT // 8, WIDTH // 8), "uint8")

        def north(ring):
            return points(
                np.asarray(ring) / [111320 * math.cos(math.radians(o["lat"])), 110540]
                + [o["lon"], o["lat"]]
            )

        def solid(p, z, g, holes):
            if len(p) < 3 or cv.contourArea(p) < 260:
                return
            z = float(np.clip(z, 3, 330))
            self.add(
                "building",
                p,
                z,
                int(g),
                holes,
                rise=math.ceil(z * 3.92),
                shadow=math.ceil(z * 1.7),
            )

        aerial = np.load(INPUT / "aerial.npy", mmap_mode="r")
        for g, z, rings in scene["scene"]["solids"]:
            p = north(rings[0])
            if leafy(aerial, p):
                # The laser survey took a clump of trees for a building. If a
                # building does stand there, the city's own footprint adds it.
                continue
            solid(p, z, MARKET + g, [north(r).tolist() for r in rings[1:]])
            cv.fillPoly(central, [p // 8], 1)
        packed = np.load(INPUT / "footprints.npz")
        paths = np.split(
            np.rint(packed["points"] * S).astype(np.int32), packed["ends"][:-1]
        )
        used = central.copy()
        from features import corrected_heights

        levels = corrected_heights(packed)
        for i, (p, z) in enumerate(zip(paths, levels, strict=True)):
            x, y, _w, _h = cv.boundingRect(p)
            if not (0 <= x < WIDTH and 0 <= y < HEIGHT):
                continue
            # Eight probes prevent duplicates along the survey edge.
            samples = p[:: max(1, len(p) // 8)]
            if central[samples[:, 1] // 8, samples[:, 0] // 8].mean() > 0.38:
                continue
            poly = cv.approxPolyDP(p, 1.8, True).reshape(-1, 2)
            solid(poly, z, 7919 * i + 17, [])
            cv.fillPoly(used, [poly // 8], 1)
        from features import features

        features(self, used)

    def lots(self):
        # Geometry only. Condo records can repeat a parcel many times.
        seen = set()
        for r in read("parcels"):
            if not r.get("shape"):
                continue
            for part in r["shape"]["coordinates"]:
                p = cv.approxPolyDP(points(part[0]), 2, True).reshape(-1, 2)
                if len(p) != 4 or not 2600 < cv.contourArea(p) < 15800:
                    continue
                key = tuple(p.mean(axis=0).round().astype(int))
                if key in seen:
                    continue
                seen.add(key)
                lengths = np.linalg.norm(p - np.roll(p, 1, axis=0), axis=1)
                if lengths.max() < 1.6 * lengths.min():
                    continue
                if lengths[0] < lengths[1]:
                    p = np.roll(p, 1, axis=0)
                self.add("yard", p)

    def context(self):
        from fringe import index_context
        from highways import index_decks
        from recreation import index_recreation
        from reservoirs import index_reservoirs

        index_context(self)
        index_reservoirs(self)
        index_decks(self)
        index_recreation(self)

    def save(self):
        BLOCKS.mkdir(exist_ok=True)
        for x, y in self.land:
            (BLOCKS / f"{x}_{y}.json").write_text(
                json.dumps(self.rows[x, y], separators=(",", ":"))
            )
        (INPUT / "cells.json").write_text(json.dumps(sorted(self.land)))
        print(len(self.land), "land and bridge tiles")


if __name__ == "__main__":
    index = Index()
    for step in (
        index.coast,
        index.parks,
        index.streets,
        index.buildings,
        index.lots,
        index.context,
        index.save,
    ):
        step()
        print(step.__name__, "ready", flush=True)
