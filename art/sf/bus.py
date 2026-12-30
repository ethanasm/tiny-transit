"""Build city bus paths, stops and compact vehicle destinations from local GTFS feeds."""

import argparse
import csv
import io
import itertools
import json
import math
import re
from collections import Counter, defaultdict
from statistics import median
from zipfile import ZipFile

from bus_stops import ordered_stops
from geometry import DX, DY, INPUT, NORTH, OUT, ROOT, WEST, project
from shapely import LineString, Point, box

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


def bus_lines(z, operator):
    names, lines = {}, {}
    for r in rows(z, "routes"):
        if r["route_type"] != "3":
            continue
        # Operator schedules attach a calendar suffix to route_id. Match
        # the stable 511 regional feed identifier instead, e.g. GG:120.
        key = r["route_id"]
        line = f"{operator}:{r['route_short_name'].strip()}" if operator else key
        name = r["route_long_name"]
        lines[key] = line
        names[line] = name.strip() if operator else route_name(name)
    return lines, names


# 511 title-cases SFMTA's stop names, so these put back capitals, then fix typos in the names themselves.
CAPITALS = re.compile(r"\b(Sf|Us|Sfsu|Uspo|Sw)\b")
SMALL = re.compile(r"(?<=\w )(?:Of The|Of|At|Near)\b|(?<=/)Opp\b")
STOP_NAMES = {
    "Bayshore Blvd & L Eland Ave": "Bayshore Blvd & Leland Ave",
    "Folsom St & 20st": "Folsom St & 20th St",
    "Fulton S T & 28th Ave": "Fulton St & 28th Ave",
    "Fulton S T & 30th Ave": "Fulton St & 30th Ave",
    "Fulton St & Stanyan Stw": "Fulton St & Stanyan St",
    "Hward St & Spear": "Howard St & Spear St",
    "Mission Bay South & 4th St Se-Fs/ Bz": "Mission Bay South & 4th St",
    "Monterey Blvd & Saint Elmo Waye": "Monterey Blvd & Saint Elmo Way",
    "Tea Garden Dr/Deyoung Museum": "Tea Garden Dr/de Young Museum",
    "Ulloa St & West Portal Ave Arrive": "Ulloa St & West Portal Ave",
}


def stop_name(raw):
    name = re.sub(r"\s*&\s*", " & ", " ".join(raw.split())).replace("Frida Khalo", "Frida Kahlo")
    name = re.sub(r"\bMc[a-z]", lambda m: "Mc" + m[0][2].upper(), STOP_NAMES.get(name, name)).replace("'S ", "'s ")
    return SMALL.sub(lambda m: m[0].lower(), CAPITALS.sub(lambda m: m[0].upper(), name))


def missing_stops(routes):
    """Muni directions drawn on the map without a passenger stop. The apps
    show these as "Stop list unavailable", so an old or partial feed must not ship."""
    return [
        f"{r['line']}/{direction}"
        for r in routes
        if ":" not in r["line"]
        for direction in sorted(set(r["directions"]))
        if not any(s["direction"] == direction for s in r.get("stops", []))
    ]


def bus_stops(z, lines, trips, bounds):
    # Keep platform positions, including opposite sides of the same street.
    # The city drawing splits paths at overlaps. Only stop_times preserves
    # the actual visit order, especially on loops and one-way streets.
    points, names = {}, {}
    for stop in rows(z, "stops"):
        if not stop["stop_lon"] or not stop["stop_lat"]:
            continue
        coordinate = float(stop["stop_lon"]), float(stop["stop_lat"])
        if bounds.covers(Point(coordinate)):
            sid = stop["stop_id"]
            points[sid] = coordinate
            names[sid] = stop_name(stop["stop_name"])
    if not points:
        raise ValueError("No bus stops in the map area")
    locations = {
        sid: {"name": names[sid], "x": x, "y": y}
        for sid, (x, y) in zip(points, project(list(points.values())).round(2))
    }
    return ordered_stops(lines, trips, rows(z, "stop_times"), locations)


def seconds(clock):
    h, m, s = map(int, clock.split(":"))
    return h * 3600 + m * 60 + s


def paces(z, lines, trips):
    """Each line's median daytime speed in map units a minute, stops included.
    The apps estimate a Muni bus's next stops with it. Regional buses have none:
    most of their trip is on freeways beyond the map."""
    runs = {t["trip_id"]: lines[t["route_id"]] for t in trips if t["route_id"] in lines}
    points = {
        s["stop_id"]: (
            (float(s["stop_lon"]) - WEST) * 1500 / DX,
            (NORTH - float(s["stop_lat"])) * 1080 / DY,
        )
        for s in rows(z, "stops")
        if s["stop_lon"] and s["stop_lat"]
    }
    calls = defaultdict(list)
    for row in rows(z, "stop_times"):
        # Timed stops only. The others have no time of their own.
        if row["trip_id"] in runs and row["arrival_time"] and row["stop_id"] in points:
            call = int(row["stop_sequence"]), row["stop_id"], seconds(row["arrival_time"])
            calls[row["trip_id"]].append(call)
    day, night = defaultdict(list), defaultdict(list)
    for trip, sequence in calls.items():
        sequence.sort()
        length = sum(
            math.dist(points[a[1]], points[b[1]])
            for a, b in itertools.pairwise(sequence)
        )
        minutes = (sequence[-1][2] - sequence[0][2]) / 60
        if length and minutes > 0:
            hour = sequence[0][2] // 3600
            (day if 7 <= hour < 20 else night)[runs[trip]].append(length / minutes)
    return {
        line: round(median(day[line] or night[line]), 1) for line in {*day, *night}
    }


def bus_routes(z, trips, operator=None):
    bounds = REGIONAL_BOUNDS if operator else BOUNDS
    lines, names = bus_lines(z, operator)
    trips = list(trips)
    stops = bus_stops(z, lines, trips, bounds)
    pace = {} if operator else paces(z, lines, trips)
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
            {
                "line": line,
                "name": name,
                "paths": paths,
                "directions": headings,
                "stops": stops[line],
                **({"pace": pace[line]} if line in pace else {}),
            }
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


def require_stops(routes):
    if missing := missing_stops(routes):
        raise ValueError(f"No stops for Muni {', '.join(missing)}. Is SF.zip 511's current file?")


def write(path, data):
    path.write_text(json.dumps(data, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--regional-only",
        choices=REGIONAL,
        nargs="+",
        help="rebuild these operators and preserve everything else",
    )
    mode.add_argument(
        "--stops-only",
        choices=("SF", *REGIONAL),
        nargs="+",
        help="refresh stop lists on existing paths for the specified operators",
    )
    args = parser.parse_args()
    if args.stops_only:
        routes = json.loads((OUT / "bus.json").read_bytes())["routes"]
        for agency in args.stops_only:
            operator = None if agency == "SF" else agency
            bounds = REGIONAL_BOUNDS if operator else BOUNDS
            with ZipFile(INPUT / f"{agency}.zip") as z:
                lines, _ = bus_lines(z, operator)
                trips = list(rows(z, "trips"))
                stops = bus_stops(z, lines, trips, bounds)
                pace = {} if operator else paces(z, lines, trips)
            if not stops:
                raise ValueError(f"No bus stop sequences for {agency}")
            matched = set(lines.values()) & {r["line"] for r in routes}
            if not matched:
                raise ValueError(f"No routes matching {agency} in bus.json")
            for route in routes:
                if route["line"] in matched:
                    route["stops"] = stops[route["line"]]
                    if route["line"] in pace:
                        route["pace"] = pace[route["line"]]
        if "SF" in args.stops_only:
            require_stops(routes)
        write(OUT / "bus.json", {"routes": routes})
        print(sum(len(r.get("stops", [])) for r in routes), "bus stop calls")
        raise SystemExit
    regional = args.regional_only or REGIONAL
    if args.regional_only:
        current = json.loads((OUT / "bus.json").read_bytes())["routes"]
        prefixes = tuple(f"{agency}:" for agency in regional)
        routes = [r for r in current if not r["line"].startswith(prefixes)]
    else:
        with ZipFile(INPUT / "SF.zip") as z:
            trips = list(rows(z, "trips"))
            routes = bus_routes(z, trips)
        require_stops(routes)
    for operator in regional:
        with ZipFile(INPUT / f"{operator}.zip") as z:
            found = bus_routes(z, rows(z, "trips"), operator)
        if not found:
            raise ValueError(f"No SF routes found for {operator}")
        routes.extend(found)
    # Muni first, then each regional operator, whichever were rebuilt.
    routes.sort(key=lambda r: r["line"].partition(":")[0] if ":" in r["line"] else "")
    if len({r["line"] for r in routes}) != len(routes):
        raise ValueError("Duplicate city bus line")
    if not args.regional_only:
        write(ROOT / "worker/src/sf-headsigns.json", headsigns(trips))
    write(OUT / "bus.json", {"routes": routes})
    print(len(routes), "bus routes")
