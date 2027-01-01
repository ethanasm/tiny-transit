"""Build a local-only, metre-scale downtown study from existing pinned inputs."""
import argparse
import gzip
import hashlib
import json
import math
from collections import defaultdict
from pathlib import Path

import shapely as geo
from shapely.geometry import LineString, Point, Polygon, box

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
TRACKS = "tools/osm/cache/routes.json"
SOURCES = {
    TRACKS: ("2026-12-13", "4aa2e0a2944aba92e421ed66ca5c913c04089781c1d307f9e1c5226404c7b0e4"),
    "art/pilot/corridor.json.gz": ("2026-12-29", "ac32d24fd4821b2692180e333c9083e6ca37277ce1eed7cbe24161dc51698723"),
    "shared/data/static.json": ("2026-12-29", "ea81f064d93ecaf904ec5917635f91a705a8ceac2cbd521e72bf37d367ba3e3c"),
    "worker/src/sf-elevation.json": ("2026-12-15", "dbd329b6f12a2c6335edf54368e86b8f255a2e3732cc32d3c12bcd55007963db"),
    "shared/fixtures/snapshot.recorded.json": ("2026-12-14", "c2b50665a848e0e8827d3ee63ed7d8b7b1f7f0051b6e717c54a9574fdc73495f"),
}
LAT, LON = 37.777502, -122.416318
EAST, NORTH = 111320 * math.cos(math.radians(LAT)), 110540
BOUNDS = box(720, 760, 2400, 2440)
LANDMARKS = {49608: "Ferry Building", 43170: "Salesforce Tower", 49807: "Transamerica Pyramid"}


def local(lat, lon):
    return (lon - LON) * EAST, (lat - LAT) * NORTH


def geographic(e, n):
    return LAT + n / NORTH, LON + e / EAST


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(path, root=ROOT):
    file = root / path
    if not file.is_file():
        raise SystemExit(f"Missing source: {file}. Restore the pinned repository file.")
    raw = file.read_bytes()
    if digest(raw) != SOURCES[path][1]:
        raise SystemExit(f"Source changed: {path}. Check provenance before updating its pin.")
    return json.loads(gzip.decompress(raw) if path.endswith(".gz") else raw)


def elevation(grid):
    def height(x, y):
        lat, lon = geographic(x, y)
        u = (lon + 122.526) * (grid["cols"] - 1) / .186
        v = (37.84 - lat) * (grid["rows"] - 1) / .141
        k = int(v) * grid["cols"] + int(u)
        a = grid["values"]

        def row(i):
            return a[i] + (a[i+1] - a[i]) * (u % 1)

        return round(max(1, row(k) * (1 - v % 1) + row(k + grid["cols"]) * (v % 1)), 2)
    return height


def parts(shape, kind):
    if shape.is_empty:
        return
    if isinstance(shape, kind):
        yield shape
    elif hasattr(shape, "geoms"):
        for child in shape.geoms:
            yield from parts(child, kind)


def rings(poly):
    return [[[round(x, 2), round(y, 2)] for x, y in ring.coords[:-1]]
            for ring in [poly.exterior, *poly.interiors]]


def terrain(city, height):
    # Clip a regular grid against the municipal shoreline, including the pier fingers.
    land = geo.union_all([Polygon(r[0], r[1:]).buffer(0) for r in city["land"]]).intersection(BOUNDS)
    land = land.simplify(.45)
    points, triangles = {}, []
    geo.prepare(land)
    for e in range(720, 2400, 40):
        for n in range(760, 2440, 40):
            cell = box(e, n, e+40, n+40)
            if not land.intersects(cell):
                continue
            patch = cell if land.contains(cell) else land.intersection(cell)
            for tri in geo.constrained_delaunay_triangles(patch).geoms:
                for x, y in tri.exterior.coords[:3]:
                    key = round(x, 2), round(y, 2)
                    triangles.append(points.setdefault(key, len(points)))
    return dict(vertices=[[x, y, height(x, y)] for x, y in points], indices=triangles)


def streets(city, height):
    for i, (name, width, _, coords) in enumerate(city["streets"]):
        for j, line in enumerate(parts(BOUNDS.intersection(LineString(coords)), LineString)):
            yield dict(id=f"road-{i}-{j}", name=name, width=width,
                       points=[[round(x, 2), round(y, 2), height(x, y)]
                               for x, y in line.segmentize(10).coords])


def buildings(solids, height):
    # Nested lidar terraces share one survey ID. Keep podium and principal
    # tower, never emit a second copy beneath a landmark replacement.
    groups = defaultdict(list)
    for group, h, loops in solids:
        x, y = loops[0][0]
        if 500 < x < 2620 and 540 < y < 2660:
            footprint = Polygon(loops[0], loops[1:]).buffer(0).intersection(BOUNDS)
            if footprint.area > 8:
                groups[group].append((h, footprint))
    for group, levels in sorted(groups.items()):
        if group in LANDMARKS:
            continue
        h, base = max(levels, key=lambda pair: pair[1].area)
        high, tower = max(levels, key=lambda pair: pair[0])
        keep = [(h, base)]
        if high > h + 12:
            keep.append((high, tower))
        for level, (rise, shape) in enumerate(keep):
            for i, p in enumerate(parts(shape.simplify(1), Polygon)):
                if p.area < 8:
                    continue
                ground = [height(*pt) for pt in p.exterior.coords]
                yield dict(id=f"{group}-{level}-{i}", base=min(ground)-2,
                           top=round(max(ground)+rise, 2), rings=rings(p))


def streetcar_tracks(osm):
    """Select the two directed Muni F ways, excluding the nearby switch."""
    nodes = {e["id"]: local(e["lat"], e["lon"]) for e in osm["elements"] if e["type"] == "node"}
    ways = {e["id"]: e for e in osm["elements"] if e["type"] == "way"}
    tracks = {}
    for direction, way, start, end in [
        ("outbound", 160305461, (2016, 1843), (1881, 1871)),
        ("inbound", 331003151, (1883, 1865), (2018, 1839)),
    ]:
        source = ways[way]
        coords = [nodes[i] for i in source["nodes"]]
        i, j = [min(range(len(coords)), key=lambda k: math.dist(coords[k], pt)) for pt in (start, end)]
        if source["tags"].get("name") != "Muni F" or i >= j or max(
                math.dist(coords[i], start), math.dist(coords[j], end)) > 1:
            raise ValueError(f"Check alignment and direction of way {way}")
        tracks[direction] = coords[i:j+1]
    return tracks


def steuart(points, track, height):
    # Retain GTFS on either side. Join on straight track, away from both
    # curves. Subdivision inserts only collinear points on the mapped ways.
    def tie(pt):
        return min(range(len(points)), key=lambda i: math.dist(points[i][:2], pt))

    before, after = tie(track[0]), tie(track[-1])
    if before >= after:
        raise ValueError("Reversed F track")
    while math.dist(points[before][:2], track[0]) < 22:
        before -= 1
    while math.dist(points[after][:2], track[-1]) < 22:
        after += 1
    bend = LineString([points[before][:2], *track, points[after][:2]]).segmentize(8)
    replacement = [[round(x, 2), round(y, 2), height(x, y), "street"] for x, y in bend.coords]
    return points[:before] + replacement + points[after+1:]


def routes(static, height, tracks):
    # Preserve shape direction and join only contiguous pieces, including
    # the N's surface/metro split and the Transbay Tube.
    groups = defaultdict(list)
    for shape in static["shapes"]:
        if shape["line"] in ("F", "14", "N", "T", "Yellow", "Red"):
            groups[shape["line"], shape["direction"]].append(shape)
    for (line, direction), shapes in sorted(groups.items()):
        points = []
        for s in sorted(shapes, key=lambda s: s["seq"]):
            path = LineString([local(*pt) for pt in s["points"]])
            for piece in parts(path.intersection(BOUNDS), LineString):
                for x, y in piece.segmentize(8).coords:
                    if points:
                        gap = math.dist(points[-1][:2], (x, y))
                        if gap < .05:
                            continue
                        if gap > 9:
                            raise ValueError(f"Disconnected {s['id']} at {x}, {y}")
                    points.append([round(x, 2), round(y, 2), height(x, y), s["level"]])
        if not points:
            continue
        if line == "F":
            points = steuart(points, tracks[direction], height)
        # Relative display planes only. Layer tags describe ordering, not
        # surveyed depths. Do not follow surface hills beneath the street.
        portal = next((i for i in range(1, len(points)) if points[i-1][3] != points[i][3]), None)
        for i, p in enumerate(points):
            if p[3] == "bart":
                p[2] = -10
            elif line == "T" and p[3] == "metro":
                p[2], p[3] = -16, "central"
            elif p[3] == "metro":
                t = 1 if portal is None else min(1, math.dist(p[:2], points[portal][:2]) / 150)
                p[2] = round((1-t)*p[2] - t*4, 2)
                if t < 1:
                    p[3] = "portal"
        yield dict(id=f"{line}-{direction}", line=line, direction=direction, points=points)


def build(output):
    survey, static, grid, recording = (read(name) for name in SOURCES if name != TRACKS)
    city = survey["city"]
    assert city["origin"] == dict(lat=LAT, lon=LON)
    height = elevation(grid)
    route_list = list(routes(static, height, streetcar_tracks(read(TRACKS))))
    stops = []
    for place in static["places"]:
        for stop in place["stops"]:
            x, y = local(stop["lat"], stop["lon"])
            if BOUNDS.covers(Point(x, y)):
                stops.append(dict(id=stop["id"], name=place["name"], level=stop["level"],
                                  at=[round(x, 2), round(y, 2), height(x, y)]))
    landmarks = [dict(id=str(key), name=name, at=[x, y, height(x, y)])
                 for (key, name), (x, y) in zip(LANDMARKS.items(), [(2000, 1983), (1707, 1358), (1192, 1952)])]
    scene = dict(origin=[LAT, LON], scale=[EAST, NORTH], bounds=BOUNDS.bounds,
                 terrain=terrain(city, height), roads=list(streets(city, height)),
                 routes=route_list, stops=stops, landmarks=landmarks)
    # A bounded sample of survey trees for the density comparison only.
    canopies = [[x, y, height(x, y)] for x, y, _ in city["trees"]
                if 720 < x < 2400 and 760 < y < 2440][::4]
    # Roof returns alone do not establish an over-water foundation.
    # Use the actual rounded triangle boundaries and omit entire unsupported
    # proxies. Never stretch the coast to fit a lidar footprint.
    mesh = scene["terrain"]
    indices = mesh["indices"]
    supported = geo.union_all([
        Polygon([mesh["vertices"][j][:2] for j in indices[i:i+3]])
        for i in range(0, len(indices), 3)
    ])
    geo.prepare(supported)
    blocks, omitted = [], []
    for block in buildings(survey["solids"]["solids"], height):
        outer, *holes = block["rings"]
        if supported.covers(Polygon(outer, holes)):
            blocks.append(block)
        else:
            omitted.append(block["id"])
    sample = dict(generatedAt=recording["generatedAt"], stale=recording["stale"],
                  vehicles=[{k: v[k] for k in ("id", "line", "agency", "lat", "lon", "direction", "source", "fixTime")}
                            for v in recording["vehicles"] if BOUNDS.covers(Point(local(v["lat"], v["lon"])))])
    output.mkdir(exist_ok=True, parents=True)

    def write(name, obj):
        raw = json.dumps(obj, separators=(",", ":"), sort_keys=True, allow_nan=False).encode()
        (output / name).write_bytes(raw)
        return dict(bytes=len(raw), sha256=digest(raw))

    files = {name: write(name, obj) for name, obj in
             [("scene.json", scene), ("blocks.json", blocks), ("canopies.json", canopies), ("recorded.json", sample)]}
    manifest = dict(version=2, omittedUnsupported=omitted, sources=SOURCES, feeds=static["generatedFrom"], bounds=BOUNDS.bounds,
                    counts={k: len(scene[k]) for k in ("routes", "roads", "stops", "landmarks")} |
                    dict(buildings=len(blocks), canopies=len(canopies), triangles=len(scene["terrain"]["indices"])//3),
                    files=files)
    write("manifest.json", manifest)
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=HERE / "data")
    build(parser.parse_args().out)
