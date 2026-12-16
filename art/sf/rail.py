"""Compile the SF passenger rail network. Keep stops from short turns and alternate trips."""

import csv
import io
import json
from collections import Counter, defaultdict
from zipfile import ZipFile

from geometry import INPUT, OUT, project
from shapely import LineString, box

BOUNDS = box(-122.526, 37.7075, -122.340, 37.840)
COLORS = {
    "train": "#d33332",
    "metro": "#007568",
    "f": "#c67520",
    "cable": "#85448b",
    "bart": "#0865b5",
}
LABELS = [
    (-122.473, 37.7694, "Golden Gate Park"),
    (-122.468, 37.797, "Presidio"),
    (-122.486, 37.7807, "Richmond"),
    (-122.485, 37.748, "Sunset"),
    (-122.431, 37.80, "Russian Hill"),
    (-122.437, 37.782, "Fillmore"),
    (-122.410, 37.7515, "Mission"),
    (-122.38, 37.7338, "Bayview"),
    (-122.428, 37.7196, "Excelsior"),
    (-122.456, 37.703, "Daly City"),
    (-122.423, 37.8267, "Alcatraz"),
    (-122.366, 37.836, "Treasure Island"),
    (-122.364, 37.765, "San Francisco Bay"),
    (-122.495, 37.7195, "Lake Merced"),
    (-122.521, 37.758, "Pacific Ocean"),
    (-122.4784, 37.817, "Golden Gate Bridge"),
    (-122.3935, 37.79555, "Ferry Building"),
    (-122.4348, 37.7624, "Castro"),
    (-122.417, 37.8082, "Fisherman’s Wharf"),
    (-122.5084, 37.76035, "Ocean Beach"),
    (-122.4476, 37.7517, "Twin Peaks"),
    (-122.4449, 37.7216, "Balboa Park"),
    (-122.502, 37.7363, "SF Zoo"),
    (-122.4662, 37.7284, "Stonestown"),
    (-122.394911, 37.776404, "4th & King"),
    (-122.392492, 37.756972, "22nd Street"),
    (-122.401665, 37.70766, "Bayshore"),
]


def station(x, y, name):
    u, v = project([[x, y]])[0].round(2)
    return {"name": name, "x": u, "y": v}


def feed(agency, z, routes, stops, bart):
    def rows(table):
        return csv.DictReader(
            io.TextIOWrapper(z.open(table + ".txt"), encoding="utf-8-sig")
        )

    modes = {}
    names = {}
    for r in rows("routes"):
        name = r["route_short_name"].strip().split("-")[0]
        if agency == "muni" and r["route_type"] not in ("0", "5"):
            continue
        if agency == "bart" and name not in ("Yellow", "Blue", "Red", "Green"):
            continue
        if agency == "caltrain":
            name = "Caltrain"
        names[r["route_id"]] = name
        modes[name] = {"bart": "bart", "caltrain": "train"}.get(
            agency,
            "f" if name == "F" else "cable" if r["route_type"] == "5" else "metro",
        )
    trips = {}
    counts = defaultdict(Counter)
    for t in rows("trips"):
        if t["route_id"] not in names:
            continue
        line = names[t["route_id"]]
        trips[t["trip_id"]] = (line, t["shape_id"])
        if agency == "caltrain" and t["route_id"] != "Local Weekday":
            continue
        counts[line, t["direction_id"]][t["shape_id"]] += 1
    selected = {key: c.most_common(1)[0][0] for key, c in counts.items()}
    # Include less frequent branches when they are the only service at a stop,
    # e.g. K, L and M trips continuing beyond Embarcadero to Folsom.
    served = defaultdict(Counter)
    for row in rows("stop_times"):
        trip = trips.get(row["trip_id"])
        if trip and (row.get("pickup_type"), row.get("drop_off_type")) != ("1", "1"):
            service, shape = trip
            served[service, row["stop_id"]][shape] += 1
    primary = set(selected.values())
    for (service, _), freq in sorted(served.items()):
        if agency == "muni" and primary.isdisjoint(freq):
            shape = freq.most_common(1)[0][0]
            selected[service, "branch-" + shape] = shape
            primary.add(shape)
    points = {s: [] for s in selected.values()}
    for p in rows("shapes"):
        if p["shape_id"] in points:
            points[p["shape_id"]].append(
                (
                    int(p["shape_pt_sequence"]),
                    (float(p["shape_pt_lon"]), float(p["shape_pt_lat"])),
                )
            )
    stations = {s["stop_id"]: s for s in rows("stops")}
    for line, sid in sorted(served):
        s = stations[stations[sid].get("parent_station") or sid]
        x, y = float(s["stop_lon"]), float(s["stop_lat"])
        if -122.526 <= x <= -122.34 and 37.7075 <= y <= 37.84:
            name = (
                s["stop_name"]
                .strip()
                .replace("San Francisco Caltrain Station", "4th & King")
            )
            stops[x, y, name].add(line)
            if agency == "bart":
                bart[x, y, name] = s["stop_id"]
    for line, mode in sorted(modes.items()):
        paths = []
        for (name, _), shp in sorted(selected.items()):
            if name != line:
                continue
            ls = LineString([q for i, q in sorted(points[shp])])
            clipped = ls.intersection(BOUNDS)
            for piece in getattr(clipped, "geoms", [clipped]):
                if piece.length < 0.0002:
                    continue
                projected = project(piece.segmentize(0.00045).coords)
                path = LineString(projected).simplify(0.045, preserve_topology=False)
                paths.append([[round(x, 2), round(y, 2)] for x, y in path.coords])
        assert paths, line
        routes.append(
            {
                "line": line,
                "agency": agency,
                "mode": mode,
                "color": COLORS[mode],
                "paths": paths,
            }
        )


def build():
    routes, stops, bart = [], defaultdict(set), {}
    for agency, name in [("muni", "SF"), ("bart", "bart"), ("caltrain", "CT")]:
        with ZipFile(INPUT / (name + ".zip")) as z:
            feed(agency, z, routes, stops, bart)
    data = {
        "routes": routes,
        "stops": [
            dict(
                **station(*key),
                lines=sorted(lines),
                **({"bart": bart[key]} if key in bart else {}),
            )
            for key, lines in sorted(stops.items())
        ],
        "labels": [
            station(x, y, label.upper() if i < 15 else label)
            for i, (x, y, label) in enumerate(LABELS)
        ],
    }
    print(
        len(routes),
        len(stops),
        [(s["name"], s["lines"]) for s in data["stops"] if "Caltrain" in s["lines"]],
    )
    (OUT / "rail.json").write_text(json.dumps(data, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    build()
