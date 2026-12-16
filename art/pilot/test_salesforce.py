"""Offline checks for the park study, including independent block rendering."""

import json
import unittest
from types import SimpleNamespace

import numpy as np

from render import ROOF, WALL, WINDOW
from salesforce import HERE, S, garden, paste, tower


class SalesforceTests(unittest.TestCase):
    def test_source_coverage_and_canopy(self):
        guide = json.loads((HERE / "park-survey.json").read_text())
        self.assertEqual(len(guide["coverage"]), 160)
        self.assertTrue(
            all(len(row) == 20 and row.isdigit() for row in guide["coverage"])
        )
        image, mask = garden()
        self.assertEqual(mask.shape, (1920 * S, 320 * S))
        self.assertEqual(mask[0, 0], 0)
        self.assertTrue(mask[50 * S : 1850 * S, 160 * S].all())
        # Substantial planting as well as non-green paths, plaza and skylights.
        r, g, b = image[mask > 0].astype(float).T
        green = ((g > r + 12) & (g > b + 18)).mean()
        self.assertGreater(green, 0.42)
        self.assertLess(green, 0.9)

    def test_tower_tapers_and_keeps_glass_off_the_roof(self):
        _, mask, height, kind = tower()
        self.assertGreater(mask[950 * S].sum(), mask[210 * S].sum() * 1.35)
        self.assertAlmostEqual(float(height.max()), 322.5)
        self.assertTrue((kind[height == height.max()] == ROOF).all())
        self.assertTrue(((kind == WINDOW) & (mask > 0)).any())

    def test_tile_crop_and_foreground_occlusion(self):
        def draw(x, w):
            z = np.zeros((24 * S, w * S), "f")
            z[:, 0] = 60
            scene = SimpleNamespace(
                x=x,
                y=100,
                w=w * S,
                h=z.shape[0],
                image=np.zeros((*z.shape, 3), "uint8"),
                height=z,
                kind=np.full(z.shape, WALL, "uint8"),
            )
            paste(scene, *garden(), 0, 0, 24)
            self.assertEqual(scene.height[0, 0], 60)
            self.assertTrue((scene.kind[:, 0] == WALL).all())
            self.assertTrue((scene.kind[:, 1:] == ROOF).all())
            return scene.image

        full = draw(70, 110)
        self.assertTrue(np.array_equal(full[:, 55 * S + 1 :], draw(125, 55)[:, 1:]))
