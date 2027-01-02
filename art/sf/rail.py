"""Compile the SF passenger rail network. Keep stops from short turns and alternate trips."""

import csv
import io
import json
import re
from collections import Counter, defaultdict
from zipfile import ZipFile

import numpy as np
from geometry import DX, DY, INPUT, NORTH, OUT, WEST, H, W, project
from scipy.interpolate import CubicSpline
from shapely import LineString, Point, box
from shapely.ops import substring

# Stop coverage ends at the city limit. Regional tracks continue to the
# edge of the artwork. Include a southern margin before projection because
# elevation moves the track north in drawing coordinates.
BOUNDS = box(WEST, NORTH - DY - 0.01, WEST + DX, NORTH)
FRAME = box(0, 0, W, H)
# Degrees, about 40 m: a stop this close to a line is on it.
NEAR = 0.0004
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


def feed(agency, z, routes, stops, bart, ways, rare):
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
    trips, headed = {}, {}
    counts = defaultdict(Counter)
    directions = defaultdict(Counter)
    for t in rows("trips"):
        if t["route_id"] not in names:
            continue
        line = names[t["route_id"]]
        trips[t["trip_id"]] = (line, t["shape_id"])
        headed[t["trip_id"]] = int(t["direction_id"])
        directions[line, t["shape_id"]][int(t["direction_id"])] += 1
        if agency == "caltrain" and t["route_id"] != "Local Weekday":
            continue
        counts[line, t["direction_id"]][t["shape_id"]] += 1
    selected = {key: c.most_common(1)[0][0] for key, c in counts.items()}
    # Include less frequent branches when they are the only service at a stop,
    # e.g. K, L and M trips continuing beyond Embarcadero to Folsom.
    served, toward, usual = defaultdict(Counter), defaultdict(set), set()
    for row in rows("stop_times"):
        trip = trips.get(row["trip_id"])
        if trip and (row.get("pickup_type"), row.get("drop_off_type")) != ("1", "1"):
            service, shape = trip
            served[service, row["stop_id"]][shape] += 1
            way = headed[row["trip_id"]]
            toward[service, row["stop_id"]].add(way)
            if shape == selected.get((service, str(way))):
                usual.add((service, way, row["stop_id"]))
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
    main = {
        (line, way): LineString([q for _, q in sorted(points[selected[line, str(way)]])])
        for line in (modes if agency == "muni" else ())
        for way in (0, 1)
        if (line, str(way)) in selected
    }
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
            if agency == "muni":
                ways[x, y, name][line] |= toward[line, sid]
                # On the line's usual way, and its trains go past: a few that start or end short call here.
                rare[x, y, name][line] |= {
                    way
                    for way in toward[line, sid]
                    if (line, way, sid) not in usual
                    and main[line, way].distance(Point(x, y)) < NEAR
                }
            if agency == "bart":
                bart[x, y, name] = s["stop_id"]
    for line, mode in sorted(modes.items()):
        paths, headings = [], []
        for (name, _), shp in sorted(selected.items()):
            if name != line:
                continue
            ls = LineString([q for i, q in sorted(points[shp])])
            clipped = ls.intersection(BOUNDS)
            for piece in getattr(clipped, "geoms", [clipped]):
                if piece.length < 0.0002:
                    continue
                projected = project(piece.segmentize(0.00045).coords)
                visible = LineString(projected).intersection(FRAME)
                for part in getattr(visible, "geoms", [visible]):
                    if part.length < 0.02:
                        continue
                    path = part.simplify(0.045, preserve_topology=False)
                    paths.append([[round(x, 2), round(y, 2)] for x, y in path.coords])
                    headings.append(directions[line, shp].most_common(1)[0][0])
        assert paths, line
        routes.append(
            {
                "line": line,
                "agency": agency,
                "mode": mode,
                "color": COLORS[mode],
                "paths": paths,
                "directions": headings,
            }
        )


# Standardize the names on opposite platforms and across agencies while keeping
# each boarding point and BART id in its original position. The clients use
# these names as label keys. Only combine known intersections and interchanges.
ALIASES = {
    "Balboa Park BART/Mezzanine Level": "Balboa Park",
    "Chinatown - Rose Pak": "Chinatown – Rose Pak",
    "Civic Center / UN Plaza": "Civic Center",
    "Fourth Street & Brannan": "4th & Brannan",
    "4th St & King St": "4th & King",
    "King St & 4th St": "4th & King",
    "19th Ave & Winston Dr": "19th Ave & Winston/Stonestown",
    "Jackson St & Mason St / Cable Car Museum": "Jackson St & Mason St",
    "Mason St & Jackson St / Cable Car Museum": "Jackson St & Mason St",
    "Mason St & Jackson St": "Jackson St & Mason St",
    "Washington St & Mason St / Cable Car Museum": "Washington St & Mason St",
    "Ucsf / Chase Center (16th St)": "UCSF / Chase Center",
    "Ucsf / Chase Center (16th Street)": "UCSF / Chase Center",
    "Ucsf Medical Center (Mariposa)": "UCSF Medical Center (Mariposa)",
    "Montgomery Street": "Montgomery",
    "Powell Street": "Powell",
    "Union Square/Market St": "Union Square/Market",
    "Embarcadero & Sansome St": "The Embarcadero & Sansome St",
    "Duboce Ave & Church St": "Church St & Duboce Ave",
    "Jackson St & Hyde St": "Hyde St & Jackson St",
    "Church St & Market St": "Church",
    "Market St & Church St": "Church",
    "Market St & South Van Ness Ave": "Van Ness",
    "Market St & Van Ness Ave": "Van Ness",
    "17th St & Castro St": "Castro",
    "Duboce St/Noe St/Duboce Park": "Duboce Park",
    "Sunset Tunnel East Portal": "Duboce Park",
    "Bayshore Blvd & Areta Ave": "Bayshore & Blanken",
    "Bayshore Blvd & Blanken Ave": "Bayshore & Blanken",
    "Bayshore Blvd & Sunnydale Ave": "Sunnydale",
    "Judah/La Playa/Ocean Beach": "Ocean Beach",
    "San Jose Ave/Glen Park": "Glen Park",
    "Orizaba Ave & Broad St": "Broad St & Orizaba Ave",
    "Powell St & California St": "California St & Powell St",
    "46th Ave & Taraval St": "Taraval St & 46th Ave",
    "19th Ave & Holloway/Sf State": "19th Ave & Holloway/SF State",
    "Wawona/46th Ave /Sf Zoo": "SF Zoo",
    "Ocean Ave/Ccsf Pedestrian Bridge": "Ocean Ave/CCSF Pedestrian Bridge",
}


# Opposite platforms can face different cross streets. These pairs use
# opposite GTFS directions and share one intersection or boarding island.
for first, second, label in [
    ("Market St & 1st St", "Market St & Battery St", "Market & 1st/Battery"),
    ("Market St & 3rd St", "Market St & Kearny St", "Market & 3rd/Kearny"),
    ("Market St & 4th St", "Market St & Stockton St", "Market & 4th/Stockton"),
    ("Market St & 6th St", "Market St & Taylor St", "Market & 6th/Taylor"),
    ("Market St & 8th St", "Market St & Hyde St", "Market & 8th/Hyde"),
    ("Market St & 9th St", "Market St & Larkin St", "Market & 9th/Larkin"),
    ("Market St & Main St", "Market St & Drumm St", "Market & Main/Drumm"),
    ("Market St & Guerrero St", "Market St & Laguna St", "Market & Guerrero/Laguna"),
    ("Church St & 18th St", "Right Of Way/18th St", "Church & 18th"),
    ("Ulloa St & Lenox Way", "Ulloa St & West Portal Ave", "Ulloa & West Portal/Lenox"),
    ("Ocean Ave & Jules Ave", "Ocean Ave & Dorado Ter", "Ocean & Jules/Dorado"),
    (
        "Ocean Ave & Victoria St",
        "Ocean Ave & Fairfield Way",
        "Ocean & Victoria/Fairfield",
    ),
]:
    ALIASES[first] = ALIASES[second] = label


def display_name(raw):
    name = " ".join(raw.split()).removeprefix("Metro ")
    name = re.sub(
        r"(/(Downtown|Downtn|Outbound|Outbd)| (North|South|In|Out)bound)$", "", name
    )
    name = name.removesuffix(" Station")
    return ALIASES.get(name, name)


def platforms(stops, bart, ways, rare):
    major = {
        display_name(key[2])
        for key, lines in stops.items()
        if key in bart or "Caltrain" in lines or " Station" in key[2]
    }
    # The outer Metro terminals have street names in GTFS.
    major.update(("Ocean Beach", "SF Zoo", "Sunnydale"))
    for key, lines in sorted(stops.items()):
        x, y, raw = key
        name = display_name(raw)
        record = dict(**station(x, y, name), lines=sorted(lines))
        if key in bart:
            record["bart"] = bart[key]
        if name in major:
            record["major"] = True
        # On the street, trains one way may stop at another corner than trains the other way.
        only = {line: min(d) for line, d in sorted(ways[key].items()) if len(d) == 1}
        if only:
            record["oneWay"] = only
        few = {line: sorted(d) for line, d in sorted(rare[key].items()) if d}
        if few:
            record["rarely"] = few
        yield record


def caltrain_approach(path, terminal):
    """Follow one physical through track from 4th & King to the tunnel.

    The two schedule shapes cut chords across the fan of sidings. These
    control points follow the projected OpenStreetMap rails in the artwork.
    Start at the platform marker and rejoin the original route inside the tunnel.
    """
    inbound = path[0][1] > path[-1][1]
    south = path[::-1] if inbound else path
    if south[0][1] >= 490:
        return path
    tail = [point for point in south if point[1] >= 594]
    if not tail:
        return path
    points = np.array(
        [
            terminal,
            (1045.86, 495.53),
            (1037.02, 502.23),
            (1031.44, 506.39),
            (1030.22, 507.28),
            (1025.62, 510.66),
            (1020.52, 514.53),
            (1018.16, 516.86),
            (1016.53, 518.70),
            (1015.36, 521.36),
            (1015.39, 523.81),
            (1016.33, 527.45),
            (1017.64, 529.95),
            (1020.06, 532.28),
            (1022.84, 534.81),
            (1030.64, 540.67),
            (1042.39, 550.06),
            (1056.70, 560.59),
            (1064.16, 566.31),
            (1068.34, 570.23),
            (1071.11, 574.80),
            (1072.31, 579.55),
            (1072.95, 584.61),
            tail[0],
        ]
    )
    distances = np.r_[0, np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))]
    curve = CubicSpline(distances, points, bc_type="natural")
    approach = curve(np.arange(0, distances[-1] - 0.05, 0.35)).round(3).tolist()
    result = approach + tail
    return result[::-1] if inbound else result


def end_at(path, platform):
    """Cut a path beside the platform it starts or ends at. A short turn that never gets there stays."""
    line, stop = LineString(path), Point(platform)
    if line.distance(stop) > 1:
        return path
    at = line.project(stop)
    first = at < line.length / 2
    kept = substring(line, at, line.length) if first else substring(line, 0, at)
    return [[round(x, 2), round(y, 2)] for x, y in kept.coords]


def build():
    routes, stops, bart = [], defaultdict(set), {}
    ways, rare = (defaultdict(lambda: defaultdict(set)) for _ in range(2))
    for agency, name in [("muni", "SF"), ("bart", "bart"), ("caltrain", "CT")]:
        with ZipFile(INPUT / (name + ".zip")) as z:
            feed(agency, z, routes, stops, bart, ways, rare)
    stations = list(platforms(stops, bart, ways, rare))
    king = {
        (line, way): (p["x"], p["y"])
        for p in stations
        if p["name"] == "4th & King"
        for line in p["lines"]
        for way in ([p["oneWay"][line]] if line in p.get("oneWay", {}) else [0, 1])
    }
    for route in routes:
        if route["agency"] == "caltrain":
            route["paths"] = [
                caltrain_approach(p, king["Caltrain", 0]) for p in route["paths"]
            ]
        elif route["line"] == "N":
            # The schedule shape carries on past the final passenger stop
            # into a turnback. End the service line at that way's platform,
            # across the T from the shape's nearest corner.
            route["paths"] = [
                end_at(path, king["N", way])
                for path, way in zip(route["paths"], route["directions"], strict=True)
            ]
    data = {
        "routes": routes,
        "stops": stations,
        "labels": [
            station(x, y, label.upper() if i < 14 else label)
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
