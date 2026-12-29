"""The city map must draw buildings without the Market Street survey."""

import sys
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pilot"))
from shaders import CityShaders, tree

import surfaces
from render import ROOF, WALL, WINDOW


class ShaderTests(unittest.TestCase):
    def test_a_building_needs_no_corridor_survey(self):
        from illustration import IllustratedScene

        class Block(CityShaders, IllustratedScene):
            def __init__(self):
                self.x = self.y = 0
                self.s, self.w, self.h = 1, 240, 240
                self.ppm, self.kz = 5.85, 3.9
                self.matrix, self.center = np.diag([5.85, 5.85]), np.zeros(2)
                self.image = np.zeros((240, 240, 3), "uint8")
                self.kind = np.zeros((240, 240), "uint8")
                self.height = np.zeros((240, 240), "f")
                self.data = {"solids": []}

        missing = mock.Mock(side_effect=AssertionError("read the corridor survey"))
        ring = [[8, 20], [30, 20], [30, 36], [8, 36]]
        with (
            mock.patch.object(surfaces, "scene", missing),
            mock.patch("illustration.scene", missing),
            mock.patch("illustration.view", missing),
            mock.patch.dict(
                sys.modules, gardens=mock.Mock(roof_color=lambda u, v: None)
            ),
        ):
            for g, z in [(3, 9), (12, 24)]:
                block = Block()
                block.shadows()
                for a, b in zip(ring, ring[1:] + ring[:1], strict=True):
                    block.wall(a, b, z, g, True)
                block.roof([ring], z, g, True)
                block.ink()
                for part in (WALL, WINDOW, ROOF):
                    self.assertGreater(np.count_nonzero(block.kind == part), 100)
                self.assertGreater(block.image[block.kind == ROOF].std(), 5)

    def test_trees_stay_drawn(self):
        img = np.zeros((64, 64, 3), "uint8")
        tree(img, 16, 16, 8, np.random.default_rng(1))
        self.assertGreater(np.count_nonzero(img.any(axis=2)), 300)


if __name__ == "__main__":
    unittest.main()
