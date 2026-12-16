"""Test the drawn street against the committed municipal network."""

import unittest

import numpy as np
from shapely import LineString, Point

import king
from city import Projection
from lidar import MAP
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
            for x, y in [(1394, 17570), (1401, 18766), (1408, 19958), (1852, 20957)]:
                dist = road.distance(Point(projection.metres([x, y])))
                self.assertAlmostEqual(dist, king.HALF_SPACING, delta=0.2)
                self.assertTrue(king.in_median(x, y))

    def test_turn_joins_both_tangents(self):
        diff = np.diff(king.median(), axis=0)
        theta = np.arctan2(diff[:, 1], diff[:, 0])
        self.assertLess(abs(np.diff(theta)).max(), np.deg2rad(2))
        self.assertTrue(np.all(np.diff(theta) < 0))
