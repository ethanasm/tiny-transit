"""Build city bus paths and compact vehicle destinations from local GTFS feeds."""

import argparse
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
# Approximate SF's southern boundary and the north end of the Golden
# Gate Bridge. The underlying tile margins include Daly City and Marin.
REGIONAL_BOUNDS = box(WEST, 37.7078, WEST + DX, 37.833)
REGIONAL = ("GG", "SM")


def rows(z, table):
    with io.TextIOWrapper(z.open(table + ".txt"), encoding="utf-8-sig") as stream:
        yield from csv.DictReader(stream)


def route_name(raw):
    name = re.sub(r"\b[a-z]", lambda m: m[0].upper(), raw.lower())
    return name.replace("Bart", "BART")


def bus_routes(z, trips, operator=None):
    bounds = REGIONAL_BOUNDS if operator else BOUNDS
    names, lines = {}, {}
    for r in rows(z, "routes"):
        if r["route_type"] != "3":  # Golden Gate also publishes ferries.
            continue
        # Operator schedules attach a calendar suffix to route_id. Match
        # the stable 511 regional feed identifier instead, e.g. GG:120.
        key = r["route_id"]
        line = f"{operator}:{r['route_short_name'].strip()}" if operator else key
        name = r["route_long_name"]
        lines[key] = line
        names[line] = name.strip() if operator else route_name(name)
    counts = defaultdict(Counter)
    directions = defaultdict(Counter)
    for t in trips:
        if t["route_id"] in lines:
            line = lines[t["route_id"]]
            counts[line][t["shape_id"]] += 1
            directions[line, t["shape_id"]][int(t["direction_id"])] += 1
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
                        paths.extend(projected(run, bounds))
                        run = []
                else:
                    if not run:
                        run.append(a)
                    run.append(b)
                    seen.add((a, b))
            if run:
                paths.extend(projected(run, bounds))
            headings.extend([direction] * (len(paths) - len(headings)))
        if not paths:
            if operator:
                continue
            raise ValueError(f"No city bus paths for {line}")
        result.append(
            {"line": line, "name": name, "paths": paths, "directions": headings}
        )
    return result


def projected(run, bounds):
    clipped = LineString(run).intersection(bounds)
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
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--regional-only",
        action="store_true",
        help="preserve shipped Muni paths and destinations",
    )
    args = parser.parse_args()
    if args.regional_only:
        current = json.loads((OUT / "bus.json").read_bytes())["routes"]
        prefixes = tuple(f"{agency}:" for agency in REGIONAL)
        routes = [r for r in current if not r["line"].startswith(prefixes)]
    else:
        with ZipFile(INPUT / "SF.zip") as z:
            trips = list(rows(z, "trips"))
            routes = bus_routes(z, trips)
    for operator in REGIONAL:
        with ZipFile(INPUT / f"{operator}.zip") as z:
            regional = bus_routes(z, rows(z, "trips"), operator)
        if not regional:
            raise ValueError(f"No SF routes found for {operator}")
        routes.extend(regional)
    if len({r["line"] for r in routes}) != len(routes):
        raise ValueError("Duplicate city bus line")
    if not args.regional_only:
        write(ROOT / "worker/src/sf-headsigns.json", headsigns(trips))
    write(OUT / "bus.json", {"routes": routes})
    print(len(routes), "bus routes")
