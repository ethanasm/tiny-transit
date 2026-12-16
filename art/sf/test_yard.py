"""The yard must keep its survey geometry and rail finish across tile seams."""

import unittest

import numpy as np
from yard import curve, ground, tracks


class YardTests(unittest.TestCase):
    def test_survey_endpoints_and_duplicate_samples(self):
        path = np.int32([[30, 64], [90, 60], [90, 60], [130, 90], [150, 130]])
        points, normals = curve(path)
        np.testing.assert_allclose(points[[0, -1]], path[[0, -1]])
        np.testing.assert_allclose(np.linalg.norm(normals, axis=1), 1)
        self.assertIsNone(curve(path[1:3]))

    def test_rail_finish_keeps_phase_and_stays_inside_parcel(self):
        class Panel:
            def __init__(self, x):
                self.origin = np.int32([x, 0])
                self.image = np.zeros((144, 200, 3), np.uint8)
                self.reserved = np.zeros((144, 200), np.uint8)
                self.lawn = self.reserved.copy()

            def records(self, key):
                if key == "rail":
                    yield (
                        np.int32([[0, 70], [118, 70], [200, 90], [276, 94]])
                        - self.origin,
                    )
                if key == "caltrain_yard":
                    yield (
                        np.int32([[22, 10], [250, 10], [250, 130], [22, 130]])
                        - self.origin,
                    )

        left, right = Panel(0), Panel(72)
        for panel in (left, right):
            ground(panel)
            tracks(panel)
        np.testing.assert_array_equal(left.image[:, 94:174], right.image[:, 22:102])
        self.assertFalse(left.image[70, :14].any())
        self.assertTrue(np.any(left.image[70, 45:105] != left.image[40, 45:105]))
