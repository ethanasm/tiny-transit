"""Checks only shipped assets, without needing survey downloads or GTFS files."""

import json
import unittest
from pathlib import Path

import cv2
from shapely.geometry import MultiLineString, Point

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "web/public/sf"


class CityMapTests(unittest.TestCase):
    def test_pyramid(self):
        self.assertEqual(cv2.imread(str(OUT / "overview.jpg")).shape[:2], (1080, 1500))
        for level in range(4):
            width, height = 1500 << level, 1080 << level
            for y in range(0, height, 512):
                for x in range(0, width, 512):
                    path = OUT / f"z{level}/{x // 512}_{y // 512}.jpg"
                    tile = cv2.imread(str(path))
                    self.assertIsNotNone(tile, path)
                    self.assertEqual(
                        tile.shape[:2],
                        (min(512, height - y), min(512, width - x)),
                        path,
                    )

    def test_terrain(self):
        grid = json.loads((ROOT / "worker/src/sf-elevation.json").read_bytes())
        self.assertEqual(len(grid["values"]), grid["rows"] * grid["cols"])

        def altitude(lon, lat):
            col = round((grid["cols"] - 1) * (lon + 122.526) / 0.186)
            row = round((grid["rows"] - 1) * (37.84 - lat) / 0.141)
            return grid["values"][row * grid["cols"] + col]

        self.assertGreater(altitude(-122.4476, 37.7517), 220)
        self.assertLess(altitude(-122.3935, 37.79555), 12)

    def test_services(self):
        network = json.loads((OUT / "rail.json").read_bytes())
        paths = {r["line"]: MultiLineString(r["paths"]) for r in network["routes"]}
        self.assertEqual(
            set(paths),
            {
                "J",
                "K",
                "L",
                "M",
                "N",
                "T",
                "CA",
                "PM",
                "PH",
                "F",
                "Blue",
                "Red",
                "Yellow",
                "Green",
                "Caltrain",
            },
        )
        stops = network["stops"]
        self.assertEqual(
            {s["name"] for s in stops if "Caltrain" in s["lines"]},
            {"4th & King", "22nd Street", "Bayshore"},
        )
        self.assertEqual(
            {s["bart"] for s in stops if "bart" in s},
            {"EMBR", "MONT", "POWL", "CIVC", "16TH", "24TH", "GLEN", "BALB"},
        )
        self.assertLess(min(s["x"] for s in stops if "N" in s["lines"]), 160)
        for s in stops:
            self.assertTrue(0 <= s["x"] <= 1500 and 0 <= s["y"] <= 1080, s)
            for line in s["lines"]:
                # Balboa Park's mezzanine is shared by separate platforms.
                tolerance = 11 if s["name"] == "Balboa Park" and "bart" not in s else 5
                self.assertLess(
                    paths[line].distance(Point(s["x"], s["y"])), tolerance, (s, line)
                )

    def test_city_station_names(self):
        stops = json.loads((OUT / "rail.json").read_bytes())["stops"]
        groups = {}
        for stop in stops:
            name = stop["name"]
            self.assertEqual(name, " ".join(name.split()))
            self.assertNotRegex(name, r"(?i)^(Metro )|bound$|/(Downtown|Downtn|Outbd)$")
            groups.setdefault(name, []).append(stop)

        for name, platforms in groups.items():
            self.assertEqual(len({p.get("major", False) for p in platforms}), 1, name)
            # A change to a GTFS name mustn't split a single interchange.
            if any("bart" in p or "Caltrain" in p["lines"] for p in platforms):
                self.assertTrue(platforms[0].get("major"), name)

        for name in (
            "Forest Hill",
            "Yerba Buena/Moscone",
            "Union Square/Market",
            "4th & Brannan",
            "UCSF / Chase Center",
            "Washington St & Mason St",
            "Duboce Park",
            "Hyde St & Jackson St",
            "Market & 1st/Battery",
            "Market & 9th/Larkin",
            "Market & 4th/Stockton",
            "Church & 18th",
            "Ocean & Victoria/Fairfield",
            "Ulloa & West Portal/Lenox",
        ):
            self.assertGreaterEqual(len(groups[name]), 2, name)

        for name in (
            "Embarcadero",
            "Montgomery",
            "Powell",
            "Civic Center",
            "Balboa Park",
        ):
            lines = {line for p in groups[name] for line in p["lines"]}
            self.assertTrue({"Yellow", "J"} <= lines, name)
        self.assertEqual(
            {line for p in groups["4th & King"] for line in p["lines"]},
            {"N", "T", "Caltrain"},
        )
        self.assertTrue(all(not p.get("major") for p in groups["Hyde St & Jackson St"]))

    def test_service_directions(self):
        lines = set()
        for file in ("rail.json", "bus.json"):
            for route in json.loads((OUT / file).read_bytes())["routes"]:
                self.assertNotIn(route["line"], lines)
                lines.add(route["line"])
                self.assertTrue(route["paths"])
                self.assertEqual(len(route["paths"]), len(route["directions"]))
                self.assertTrue(set(route["directions"]) <= {0, 1})
                for path in route["paths"]:
                    self.assertGreaterEqual(len(path), 2)
                    self.assertTrue(
                        all(0 <= x <= 1500 and 0 <= y <= 1080 for x, y in path)
                    )
        self.assertTrue({"Caltrain", "PH", "Yellow", "N", "38R", "14"} <= lines)

    def test_fourth_and_king_termini_meet_their_platforms(self):
        network = json.loads((OUT / "rail.json").read_bytes())
        for route in network["routes"]:
            if route["line"] not in ("N", "Caltrain"):
                continue
            platform = [
                Point(p["x"], p["y"])
                for p in network["stops"]
                if p["name"] == "4th & King" and route["line"] in p["lines"]
            ]
            for path in route["paths"]:
                self.assertLess(
                    min(
                        s.distance(Point(p))
                        for s in platform
                        for p in (path[0], path[-1])
                    ),
                    1,
                )

    def test_caltrain_uses_the_yard_through_track_in_both_directions(self):
        network = json.loads((OUT / "rail.json").read_bytes())
        ct = next(r for r in network["routes"] if r["line"] == "Caltrain")
        for path in ct["paths"]:
            line = MultiLineString([path])
            for x, y in [
                (1020.52, 514.53),
                (1015.36, 521.36),
                (1016.33, 527.45),
                (1022.84, 534.81),
                (1042.39, 550.06),
            ]:
                self.assertLess(line.distance(Point(x, y)), 0.04)

    def test_fogged_land_is_not_labelled(self):
        network = json.loads((OUT / "rail.json").read_bytes())
        labels = {point["name"] for point in network["labels"]}
        self.assertNotIn("DALY CITY", labels)
        self.assertIn("Golden Gate Bridge", labels)
        self.assertIn("TREASURE ISLAND", labels)

    def test_regional_tracks_continue_to_the_frame(self):
        network = json.loads((OUT / "rail.json").read_bytes())
        for route in network["routes"]:
            if route["agency"] == "muni":
                continue
            for path in route["paths"]:
                ends = (path[0], path[-1])
                if route["agency"] == "bart":
                    self.assertEqual(max(x for x, _ in ends), 1500, route["line"])
                if route["line"] in ("Red", "Yellow", "Caltrain"):
                    self.assertEqual(max(y for _, y in ends), 1080, route["line"])
        self.assertTrue(
            any(
                p[0][1] == 1080 and p[-1][0] == 1500
                for r in network["routes"]
                if r["mode"] == "bart"
                for p in r["paths"]
            )
        )
