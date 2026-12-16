"""Build city bus paths and compact vehicle destinations from local 511 schedules."""

import csv
import io
import itertools
import json
import re
from collections import Counter, defaultdict
from zipfile import ZipFile

from geometry import DX, DY, INPUT, NORTH, OUT, ROOT, WEST, project
from shapely import LineString, box

BOUNDS = box(WEST, NORTH - DY, WEST + DX, NORTH)


def rows(z, table):
    with io.TextIOWrapper(z.open(table + ".txt"), encoding="utf-8-sig") as stream:
        yield from csv.DictReader(stream)


def route_name(raw):
    name = re.sub(r"\b[a-z]", lambda m: m[0].upper(), raw.lower())
    return name.replace("Bart", "BART")


def bus_routes(z, trips):
    names = {
        r["route_id"]: route_name(r["route_long_name"])
        for r in rows(z, "routes")
        if r["route_type"] == "3"
    }
    counts = defaultdict(Counter)
    directions = defaultdict(Counter)
    for t in trips:
        if t["route_id"] in names:
            counts[t["route_id"]][t["shape_id"]] += 1
            directions[t["route_id"], t["shape_id"]][int(t["direction_id"])] += 1
    coords = {k: [] for shapes in counts.values() for k in shapes}
    for row in rows(z, "shapes"):
        if row["shape_id"] in coords:
            coords[row["shape_id"]].append(
                (
                    int(row["shape_pt_sequence"]),
                    float(row["shape_pt_lon"]),
                    float(row["shape_pt_lat"]),
                )
            )
    result = []
    for line, name in sorted(names.items()):
        # Include branches and short turns, but do not redraw the same
        # stretches of road every time another trip reuses them.
        paths, headings = [], []
        seen = set()
        for key, _ in counts[line].most_common():
            direction = directions[line, key].most_common(1)[0][0]
            points = [(x, y) for _, x, y in sorted(coords[key])]
            run = []
            for a, b in itertools.pairwise(points):
                if a == b:
                    continue
                if (a, b) in seen:
                    if run:
                        paths.extend(projected(run))
                        run = []
                else:
                    if not run:
                        run.append(a)
                    run.append(b)
                    seen.add((a, b))
            if run:
                paths.extend(projected(run))
            headings.extend([direction] * (len(paths) - len(headings)))
        if not paths:
            raise ValueError(f"No city bus paths for {line}")
        result.append(
            {"line": line, "name": name, "paths": paths, "directions": headings}
        )
    return result


def projected(run):
    clipped = LineString(run).intersection(BOUNDS)
    for piece in getattr(clipped, "geoms", [clipped]):
        if piece.length < 0.00002:
            continue
        shape = LineString(project(piece.segmentize(0.00045).coords))
        yield [
            [round(x, 2), round(y, 2)]
            for x, y in shape.simplify(0.08, preserve_topology=False).coords
        ]


def destination(t):
    return t["trip_headsign"].strip().replace("`", "'").replace(" + ", " & ")


def headsigns(trips):
    # Muni's service suffix (e.g. _M21) varies by calendar. Most trips use
    # their usual terminus; store overrides for short turns and branches.
    usual = defaultdict(Counter)
    for t in trips:
        usual[t["route_id"], t["direction_id"]][destination(t)] += 1
    routes = {line: ["", ""] for line in sorted({t["route_id"] for t in trips})}
    for (line, direction), counts in usual.items():
        routes[line][int(direction)] = counts.most_common(1)[0][0]
    exceptions = {}
    for t in trips:
        line = t["route_id"]
        label = destination(t)
        if label != routes[line][int(t["direction_id"])]:
            trip = t["trip_id"].split("_")[0]
            if exceptions.setdefault(trip, label) != label:
                raise ValueError(f"Conflicting Muni destinations for {trip}")
    with ZipFile(INPUT / "CT.zip") as z:
        caltrain = {t["trip_id"]: destination(t) for t in rows(z, "trips")}
    return {"routes": routes, "exceptions": exceptions, "caltrain": caltrain}


def write(path, data):
    path.write_text(json.dumps(data, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    with ZipFile(INPUT / "SF.zip") as z:
        trips = list(rows(z, "trips"))
        routes = bus_routes(z, trips)
    write(OUT / "bus.json", {"routes": routes})
    write(ROOT / "worker/src/sf-headsigns.json", headsigns(trips))
    print(len(routes), "bus routes")
