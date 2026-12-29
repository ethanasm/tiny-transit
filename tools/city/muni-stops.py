"""Name the All SF rail stop behind each Muni stop code, so the Worker can place 511's predictions.

Usage: python3 tools/city/muni-stops.py muni_gtfs-current.zip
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
# Map units. rail.json is drawn from the same coordinates, so a match is exact but for rounding.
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


if __name__ == "__main__":
    with ZipFile(sys.argv[1]) as feed:
        names = stop_names(feed)
    OUT.write_text(json.dumps(names, ensure_ascii=False, indent=0) + "\n")
    print(f"{len(names)} stops")
