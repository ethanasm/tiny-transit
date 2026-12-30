"""Pair All SF's Muni stops with their stop codes, so the Worker can place 511's predictions.

Usage: python3 tools/city/muni-stops.py .local/coverage/SF.zip  (511's Muni feed)
"""
import csv
import io
import json
import math
import sys
from collections import defaultdict
from zipfile import ZipFile

from network import RAIL, ROOT, project

OUT = ROOT / "worker/src/sf-muni-stops.json"
BUS = ROOT / "worker/src/sf-bus-stops.json"
# Map units. rail.json and bus.json are drawn from the same coordinates, so a match is exact but for rounding.
NEAR = 0.5


def rows(feed, table):
    with io.TextIOWrapper(feed.open(table + ".txt"), encoding="utf-8-sig") as stream:
        yield from csv.DictReader(stream)


def stop_names(feed):
    lines = {r["line"] for r in RAIL["routes"] if r["agency"] == "muni"}
    trips = {r["trip_id"]: r["route_id"] for r in rows(feed, "trips") if r["route_id"] in lines}
    served = defaultdict(set)
    for r in rows(feed, "stop_times"):
        if r["trip_id"] in trips:
            served[r["stop_id"]].add(trips[r["trip_id"]])
    names, missing = {}, []
    for stop in rows(feed, "stops"):
        serving = served.get(stop["stop_id"])
        if not serving:
            continue
        at = project(float(stop["stop_lon"]), float(stop["stop_lat"]))
        near = min((s for s in RAIL["stops"] if serving & set(s["lines"])), key=lambda s: math.dist(at, (s["x"], s["y"])))
        if math.dist(at, (near["x"], near["y"])) > NEAR:
            missing.append(stop["stop_name"])
            continue
        # 511 identifies a stop by the code on its sign.
        names[stop["stop_code"]] = near["name"]
    if missing:
        sys.exit("Not in web/public/sf/rail.json: " + ", ".join(sorted(missing)))
    return dict(sorted(names.items()))


def stop_codes(feed, routes):
    """The codes of each line's stops in the order bus.json lists them, with "" for one the feed doesn't have."""
    runs = {r["trip_id"]: (r["route_id"], int(r["direction_id"])) for r in rows(feed, "trips")}
    served = defaultdict(set)
    for r in rows(feed, "stop_times"):
        served[runs[r["trip_id"]]].add(r["stop_id"])
    stops = {s["stop_id"]: (s["stop_code"], project(float(s["stop_lon"]), float(s["stop_lat"]))) for s in rows(feed, "stops")}
    codes, missing = {}, []
    for route in routes:
        if ":" in route["line"] or not route.get("stops"):
            continue
        line = []
        for stop in route["stops"]:
            near = [stops[i] for i in served[route["line"], stop["direction"]]]
            code, at = min(near, key=lambda s: math.dist(s[1], (stop["x"], stop["y"])), default=("", (math.inf, math.inf)))
            if math.dist(at, (stop["x"], stop["y"])) > NEAR:
                code = ""
                missing.append(f'{route["line"]} {stop["name"]}')
            line.append(code)
        codes[route["line"]] = line
    return codes, missing



if __name__ == "__main__":
    bus = json.loads((ROOT / "web/public/sf/bus.json").read_text())
    with ZipFile(sys.argv[1]) as feed:
        names = stop_names(feed)
        codes, missing = stop_codes(feed, bus["routes"])
    OUT.write_text(json.dumps(names, ensure_ascii=False, indent=0) + "\n")
    BUS.write_text("{\n" + ",\n".join(f"{json.dumps(k)}: {json.dumps(v, separators=(',', ':'))}" for k, v in codes.items()) + "\n}\n")
    print(f"{len(names)} rail stops, {sum(len(v) for v in codes.values())} bus stops on {len(codes)} lines")
    if missing:
        print(f"{len(missing)} bus stops without a code: " + ", ".join(missing[:20]))
