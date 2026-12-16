"""The viaduct must hide traffic underneath but never the Market streetcar."""

import unittest
from types import SimpleNamespace

import numpy as np

import central
from city import ASPHALT
from lidar import K
from render import GROUND, ROOF, WALL


def scene(x, y, w, h):
    return SimpleNamespace(
        x=x,
        y=y,
        w=w,
        h=h,
        s=1,
        image=np.full((h, w, 3), 211, "uint8"),
        kind=np.full((h, w), GROUND, "uint8"),
        height=np.zeros((h, w), "f"),
    )


class CentralFreewayTests(unittest.TestCase):
    def test_traffic_under_deck_and_descent_to_octavia(self):
        view = scene(7800, 7700, 2700, 1200)
        central.ramps(view.x, view.y, view.image, 1)
        central.landmark(view)
        stations = np.arange(7872, 10218)
        axis = central.alignment().xy
        center = np.interp(stations, axis[:, 0], axis[:, 1])
        rows = np.rint(center - K * central.height(stations)).astype(int) - view.y
        pixels = rows, stations - view.x
        self.assertTrue((view.kind[pixels] == WALL).all())
        self.assertTrue((np.diff(view.height[pixels]) <= 0).all())
        # Vehicle mask height at the Mission and Valencia crossings.
        for x, y in [(8168, 8414), (9350, 7960)]:
            self.assertGreater(view.height[y - view.y, x - view.x], 10)
        self.assertFalse(view.height[:, 10180 - view.x :].any())
        self.assertTrue((view.image[8141 - view.y, 10234 - view.x] == ASPHALT).all())
        self.assertTrue((view.kind[:, 10265 - view.x :] == GROUND).all())

    def test_piers_cast_shadow_and_preserve_foreground(self):
        view = scene(8700, 7800, 700, 500)
        view.kind[150:240, 200:250] = ROOF
        view.height[150:240, 200:250] = 30
        central.landmark(view)
        self.assertTrue((view.image[150:240, 200:250] == 211).all())
        self.assertTrue((view.kind[150:240, 200:250] == ROOF).all())
        # The pier by Valencia reaches the ground below the girder.
        self.assertEqual(view.kind[8063 - view.y, 9222 - view.x], WALL)
        self.assertTrue((view.image[8080 - view.y, 9200 - view.x] < 211).all())

    def test_lane_paint_and_depth_are_independent_of_block_origin(self):
        a = scene(8500, 7700, 1000, 800)
        b = scene(8800, 7700, 1000, 800)
        central.landmark(a)
        central.landmark(b)
        for layer in ("image", "height"):
            np.testing.assert_array_equal(
                getattr(a, layer)[:, 420:840], getattr(b, layer)[:, 120:540]
            )
