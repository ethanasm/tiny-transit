"""Offline regression checks. No server, map bundle, or API key required."""

import unittest

import numpy as np
from shapely.geometry import LineString, Point
from shapely.ops import unary_union

from fetch import intersects
from render import GROUND, ROOF, WALL, WINDOW, H, View, W
from survey import solids


class SurveyTests(unittest.TestCase):
    def test_stepped_roof_and_isolated_noise(self):
        grid = np.zeros((130, 130), "f")
        grid[10:100, 10:100] = 19
        grid[30:75, 30:75] = 87
        grid[115:117, 115:117] = 135
        blocks = list(solids(grid))
        self.assertEqual([b[1] for b in blocks], [19, 87])
        self.assertEqual(blocks[0][0], blocks[1][0])

    def test_ept_extent(self):
        bounds = [-13638427, 4536043, -10345, -13617317, 4557153, 10765]
        self.assertTrue(intersects(bounds, "0-0-0-0", "rincon"))
        self.assertFalse(intersects(bounds, "8-0-0-0", "financial"))

    def test_streets_join_across_split_curb_ids(self):
        data = View("rincon", 1).data
        for street in ["MAIN", "BEALE", "FOLSOM"]:
            road = unary_union(
                [
                    LineString(p).buffer(w)
                    for n, w, _, p in data["streets"]
                    if n == street
                ]
            )
            self.assertEqual(road.geom_type, "Polygon", street)
        self.assertLess(
            min(Point(p).distance(Point(0, 0)) for p in data["crossings"]), 4
        )

    def test_visibility_and_geometry(self):
        for name in ["rincon", "financial"]:
            with self.subTest(name=name):
                art = View(name, 1)
                plain = View(name, 1)
                self.assertFalse(
                    any(
                        status.startswith("Existing") and paint == "red lane"
                        for _, status, paint, _ in art.data["transit"]
                    )
                )
                self.assertEqual(art.draw().shape, (H, W, 3))
                plain.draw(style=False)
                np.testing.assert_array_equal(plain.height, art.height)
                window = art.kind == WINDOW
                self.assertGreater(window.mean(), 0.1)
                self.assertTrue((plain.kind[window] == WALL).all())
                self.assertGreater((art.kind == ROOF).mean(), 0.05)
                self.assertGreater((art.kind == GROUND).mean(), 0.03)
                self.assertGreater(art.height.max(), 100)


if __name__ == "__main__":
    unittest.main()
