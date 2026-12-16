"""Offline checks of the survey alignment and the two bridge masks."""

import unittest
from types import SimpleNamespace

import numpy as np

from bay_bridge import TOWER, axis, landmark, on_deck
from render import GROUND, ROOF, WALL


class BayBridgeTests(unittest.TestCase):
    def test_upper_deck_follows_westbound_centerline(self):
        for y, x in [(21577.2, 4815.5), (23283.7, 5040.9), (24580, 5200.6)]:
            self.assertAlmostEqual(axis(y), x, delta=1)
        self.assertTrue(on_deck(5200, TOWER))
        self.assertFalse(on_deck(5450, TOWER))
        self.assertFalse(on_deck(4800, 18000))

    def test_structures_cut_out_water_but_do_not_hide_traffic(self):
        view = SimpleNamespace(
            x=4800,
            y=24000,
            w=800,
            h=1000,
            s=1,
            image=np.full((1000, 800, 3), 182, "uint8"),
            height=np.zeros((1000, 800), "f"),
            kind=np.full((1000, 800), GROUND, "uint8"),
        )
        # A taller foreground building should still cover the steelwork.
        view.height[270:310, :] = 70
        view.kind[270:310, :] = ROOF
        landmark(view)
        self.assertTrue((view.image[270:310, :] == 182).all())
        self.assertTrue((view.kind[270:310, :] == ROOF).all())
        rows, cols = np.indices(view.height.shape)
        distance = np.abs(
            cols + view.x - np.array([axis(y + view.y) for y in range(view.h)])[:, None]
        )
        lanes = (distance < 50) & (view.height < 70)
        self.assertTrue((view.height[lanes] == 0).all())
        self.assertTrue(
            (view.kind[lanes] == WALL).any()
        )  # Cross-beams above the roadway.
        # Beyond the tower, suspension cables project across the outer
        # shoulder while the original center markings stay uncovered.
        self.assertTrue((view.image[(distance < 30) & (rows > 600)] == 182).all())
        sides = (distance > 70) & (view.height < 70)
        self.assertTrue((view.kind[sides] == WALL).any())
        self.assertTrue((view.kind[sides] == ROOF).any())
        self.assertTrue((view.height[sides & (view.kind != GROUND)] > 0).all())
