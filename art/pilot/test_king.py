"""Test the drawn street against the committed municipal network."""

import json
import math
import unittest
from pathlib import Path

import numpy as np
from shapely import LineString, Point

import king
from city import Projection
from lidar import LAT, LON, MAP
from snapshot import read


class BallparkRoadTests(unittest.TestCase):
    def test_corridor_straight_and_parallel_through_intersections(self):
        projection = Projection(MAP)
        records = king.streets(read()["city"]["streets"], projection)
        roads = [
            LineString(path) for name, w, d, path in records if name == "KING DIVIDED"
        ]
        self.assertEqual(len(roads), 2)
        self.assertAlmostEqual(
            roads[0].distance(roads[1]), 2 * king.HALF_SPACING, delta=0.1
        )
        for point in king.corridor()[::10]:
            for road in roads:
                self.assertAlmostEqual(
                    road.distance(Point(projection.metres(point))),
                    king.HALF_SPACING,
                    delta=0.1,
                )
        for road in roads:
            self.assertTrue(road.is_simple)
            for x, y in [(1396, 17570), (1404, 18766), (1413, 19958), (1870, 20957)]:
                dist = road.distance(Point(projection.metres([x, y])))
                self.assertAlmostEqual(dist, king.HALF_SPACING, delta=0.2)
                self.assertTrue(king.in_median(x, y))

    def test_both_carriageways_follow_the_shipped_n_to_the_portal(self):
        projection = Projection(MAP)
        roads = [
            LineString(path)
            for name, _, _, path in king.streets(read()["city"]["streets"], projection)
            if name == "KING DIVIDED"
        ]
        data = json.loads(
            (
                Path(__file__).resolve().parents[2] / "shared/data/static.json"
            ).read_bytes()
        )
        for shape_id in ["muni:N:outbound:0", "muni:N:inbound:3"]:
            shape = next(s for s in data["shapes"] if s["id"] == shape_id)
            lat, lon = np.array(shape["points"]).T
            path = LineString(
                np.column_stack(
                    (
                        (lon - LON) * 111320 * math.cos(math.radians(LAT)),
                        (lat - LAT) * 110540,
                    )
                )
            )
            count = 0
            for d in np.linspace(0, path.length, 700):
                p = path.interpolate(d)
                x, y = projection.xy(p.coords[0])
                if y < 16684:
                    continue
                count += 1
                self.assertTrue(king.in_median(x, y))
                for road in roads:
                    self.assertAlmostEqual(
                        road.distance(p), king.HALF_SPACING, delta=0.1
                    )
            self.assertGreater(count, 600)

    def test_turn_joins_both_tangents(self):
        diff = np.diff(king.median(), axis=0)
        theta = np.arctan2(diff[:, 1], diff[:, 0])
        self.assertLess(abs(np.diff(theta)).max(), np.deg2rad(2))
        # King turns steadily toward Townsend before the reverse bends
        # on the Embarcadero. Include the tangent beyond the portal.
        self.assertTrue(np.all(np.diff(theta)[king.median()[1:-1, 0] < 1700] < 0))
        direction = np.diff(king.corridor(), axis=0)
        self.assertLess(
            abs(np.diff(np.arctan2(direction[:, 1], direction[:, 0]))).max(),
            np.deg2rad(2),
        )
