"""Prepare DataSF ground geometry in the app manifest's east/north metres."""

import argparse
import hashlib
import json
import math
from collections import defaultdict
from pathlib import Path
from statistics import median
from tempfile import NamedTemporaryFile
from urllib.parse import urlencode

from shapely import affinity, make_valid
from shapely.geometry import Point, box, shape

from fetch import CITY, HERE, download

MANIFEST = HERE.parents[1] / "web" / "public" / "lidar" / "manifest.json"
OUTPUT = HERE / ".local" / "city.json"
SHORELINE = "txuc-3kzm"
PARKS = "gtr9-ntp6"
SOURCE = "https://data.sf.gov"
PAGE_SIZE = 12_000
PADDING = 240


class AppGrid:
    def __init__(self, manifest):
        self.origin = manifest["origin"]
        self.east_scale = 111_320 * math.cos(math.radians(self.origin["lat"]))
        self.north_scale = 110_540
        a, b, x0, c, d, y0 = manifest["georef"]
        det = a * d - b * c
        corners = [
            ((d * (x - x0) - b * (y - y0)) / det, (a * (y - y0) - c * (x - x0)) / det)
            for x in (0, manifest["width"])
            for y in (0, manifest["height"])
        ]
        east, north = zip(*corners)
        self.bounds = box(
            min(east) - PADDING,
            min(north) - PADDING,
            max(east) + PADDING,
            max(north) + PADDING,
        )

    def lonlat(self, east, north):
        return (
            self.origin["lon"] + east / self.east_scale,
            self.origin["lat"] + north / self.north_scale,
        )

    def project(self, geometry):
        return affinity.affine_transform(
            geometry,
            [
                self.east_scale,
                0,
                0,
                self.north_scale,
                -self.east_scale * self.origin["lon"],
                -self.north_scale * self.origin["lat"],
            ],
        )


def page(table, options):
    params = urlencode(options)
    key = hashlib.sha256(params.encode()).hexdigest()[:16]
    path = download(f"{SOURCE}/resource/{table}.json?{params}", f"city/{table}-{key}.json")
    return json.loads(path.read_bytes())


def rows(table, fields, condition=""):
    metadata = json.loads(
        download(f"{SOURCE}/api/views/{table}.json", f"city/{table}.json").read_bytes()
    )
    if metadata.get("licenseId") != "PDDL":
        raise ValueError(f"Check license of {table}")
    offset = 0
    while True:
        batch = page(
            table,
            {
                "$select": fields,
                "$where": condition or "1=1",
                "$order": ":id",
                "$limit": PAGE_SIZE,
                "$offset": offset,
            },
        )
        yield from batch
        if len(batch) < PAGE_SIZE:
            break
        offset += len(batch)


def municipal_rows(grid, key):
    table, fields, condition = CITY[key]
    where = [condition] if condition else []
    if key == "trees":
        bounds = grid.bounds.bounds
        west, south = grid.lonlat(*bounds[:2])
        east, north = grid.lonlat(*bounds[2:])
        where.extend(
            [
                "planttype='Tree'",
                f"longitude between {west:.8f} and {east:.8f}",
                f"latitude between {south:.8f} and {north:.8f}",
            ]
        )
    else:
        where.append(within_box(grid, fields.split(",")[-1]))
    where.extend(
        {
            "transit": ["status='Existing permanent transit lanes'", "redlane='red lane'"],
            "crossings": ["continental='YES'"],
            "streets": ["layer='STREETS'"],
        }.get(key, [])
    )
    count = 0
    for count, record in enumerate(rows(table, fields, " and ".join(where)), 1):
        yield record
    print(f"{key}: {count} records", flush=True)


def parts(geometry, geometry_type):
    if geometry.is_empty:
        return
    if geometry.geom_type == geometry_type:
        yield geometry
    else:
        for part in getattr(geometry, "geoms", []):
            yield from parts(part, geometry_type)


def coordinates(path, closed=False):
    coords = list(path.coords)
    if closed:
        coords.pop()
    return [[round(x, 2), round(y, 2)] for x, y in coords]


def rings(polygon):
    return [
        coordinates(ring, closed=True)
        for ring in [polygon.exterior, *polygon.interiors]
    ]


def within_box(grid, field):
    bounds = grid.bounds.bounds
    west, south = grid.lonlat(*bounds[:2])
    east, north = grid.lonlat(*bounds[2:])
    return f"within_box({field},{north:.8f},{west:.8f},{south:.8f},{east:.8f})"


def curb_distances(segments, centerline, require_interior=False):
    for segment in segments:
        # Space samples by distance so tightly curved source lines do not outweigh a blockface.
        for f in (0.2, 0.5, 0.8):
            point = segment.interpolate(f, normalized=True)
            distance = centerline.distance(point)
            if not 2 < distance < 25:
                continue
            if not require_interior or 0.5 < centerline.project(point) < centerline.length - 0.5:
                yield distance


def roads(grid):
    curbs = {}
    by_cnn = defaultdict(list)
    for row in municipal_rows(grid, "curbs"):
        cid = row["curb_zone_id"]
        if cid in curbs:
            continue
        curb = grid.project(shape(row["shape"]))
        curbs[cid] = curb
        by_cnn[row.get("street_cnn")].append(curb)

    streets = []
    widths = defaultdict(list)
    for row in municipal_rows(grid, "streets"):
        centerline = grid.project(shape(row["line"]))
        cnn = row["cnn"]
        name = row["street"]
        for line in parts(centerline, "LineString"):
            distances = list(curb_distances(by_cnn.get(cnn, []), line))
            if not distances and cnn.isdigit():
                # Some split street segments retain their original curb identifiers.
                parent = str(int(cnn) // 1000 * 1000)
                distances = list(curb_distances(by_cnn.get(parent, []), line, True))
            width = median(distances) if distances else None
            if width is not None:
                widths[name].append(width)
            for segment in parts(line.intersection(grid.bounds), "LineString"):
                if segment.length >= 1:
                    streets.append((name, width, row.get("oneway"), coordinates(segment)))

    typical_width = {name: median(values) for name, values in widths.items()}
    street_paths = []
    for name, width, oneway, path in streets:
        typical = typical_width.get(name)
        if width is None or (typical is not None and width < 0.62 * typical):
            width = typical if typical is not None else 6.0
        street_paths.append([name, round(width, 2), oneway, path])

    curb_paths = [
        coordinates(segment)
        for curb in curbs.values()
        for segment in parts(curb.intersection(grid.bounds), "LineString")
        if segment.length >= 0.5
    ]
    return street_paths, curb_paths


def coast(grid):
    land = []
    shoreline = []
    for row in rows(SHORELINE, "the_geom"):
        boundary = make_valid(grid.project(shape(row["the_geom"])))
        for polygon in parts(boundary, "Polygon"):
            if not polygon.intersects(grid.bounds):
                continue
            polygon = polygon.simplify(0.25, preserve_topology=True)
            for part in parts(polygon.intersection(grid.bounds), "Polygon"):
                land.append(rings(part))
            for segment in parts(polygon.boundary.intersection(grid.bounds), "LineString"):
                shoreline.append(coordinates(segment))
    if not land:
        raise ValueError("Missing land geometry")
    return land, shoreline


def park_areas(grid):
    park_types = (
        "'Neighborhood Park or Playground','Mini Park','Regional Park',"
        "'Community Garden','Parkway'"
    )
    where = f"propertytype in ({park_types}) and {within_box(grid, 'shape')}"
    parks = []
    for row in rows(PARKS, "property_name,shape", where):
        park = make_valid(grid.project(shape(row["shape"]))).simplify(0.25)
        for segment in parts(park.intersection(grid.bounds), "Polygon"):
            if segment.area >= 1:
                parks.append([row["property_name"], rings(segment)])
    return parks


def build(grid):
    land, shoreline = coast(grid)
    streets, curbs = roads(grid)
    crossings = []
    for row in municipal_rows(grid, "crossings"):
        point = grid.project(shape(row["shape"]))
        crossings.append([round(point.x, 2), round(point.y, 2)])

    trees = []
    for row in municipal_rows(grid, "trees"):
        x, y = float(row["longitude"]), float(row["latitude"])
        point = grid.project(Point(x, y))
        trees.append([round(point.x, 2), round(point.y, 2), float(row.get("mapdbh") or 0)])

    lanes = []
    for row in municipal_rows(grid, "transit"):
        road = grid.project(shape(row["shape"]))
        for segment in parts(road.intersection(grid.bounds), "LineString"):
            lanes.append([row["st_name"], row.get("direction"), coordinates(segment)])

    return {
        "origin": grid.origin,
        "streets": streets,
        "curbs": curbs,
        "trees": trees,
        "crossings": crossings,
        "lanes": lanes,
        "land": land,
        "shoreline": shoreline,
        "parks": park_areas(grid),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, default=MANIFEST)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    snapshot = build(AppGrid(json.loads(args.manifest.read_bytes())))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", dir=args.output.parent, delete=False) as temp:
        temp_path = Path(temp.name)
        try:
            json.dump(snapshot, temp, separators=(",", ":"), allow_nan=False)
            temp.close()
            temp_path.replace(args.output)
        finally:
            temp_path.unlink(missing_ok=True)
    print(args.output)
    print(", ".join(f"{key}={len(value)}" for key, value in snapshot.items() if key != "origin"))


if __name__ == "__main__":
    main()
