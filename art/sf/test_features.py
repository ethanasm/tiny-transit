"""Synthetic height checks independent of local survey downloads."""

import unittest

import numpy as np
from features import corrected_heights


class HeightTests(unittest.TestCase):
    def heights(self, width=0.35, neighbor=8, red=54, infrared=180):
        def footprint(x, w):
            return [[x, 10], [x + w, 10], [x + w, 12], [x, 12], [x, 10]]

        packed = {
            "points": np.float32(footprint(10, width) + footprint(15, 2)),
            "ends": np.array([5, 10]),
            "levels": np.array([50.0, float(neighbor)]),
        }
        image = np.full((160, 160, 4), [red, 100, 50, infrared], "uint8")
        values = corrected_heights(packed, image)
        self.assertEqual(packed["levels"][0], 50)
        return list(values)

    def test_isolated_canopy_return_uses_neighborhood_height(self):
        self.assertEqual(self.heights(), [8, 8])

    def test_keeps_nearby_towers_broad_roofs_and_unverified_returns(self):
        self.assertEqual(self.heights(neighbor=41), [50, 41])
        self.assertEqual(self.heights(width=1.25), [50, 8])
        self.assertEqual(self.heights(red=160, infrared=110), [50, 8])
        self.assertEqual(self.heights(red=0, infrared=0), [50, 8])
