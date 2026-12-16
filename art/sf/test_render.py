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
                tolerance = 11 if s["name"] == "Balboa Park BART/Mezzanine Level" else 5
                self.assertLess(
                    paths[line].distance(Point(s["x"], s["y"])), tolerance, (s, line)
                )
