"""The photographs must land where the streets and vehicles are drawn."""

import json
import unittest
from unittest import mock

import cv2
import numpy as np
from blocks_data import leafy
from geometry import INPUT, OUT, project
from photo import CELL, PX, PY, S, bay, flat, match, surface


class PhotoTests(unittest.TestCase):
    def test_flat_undoes_the_map_projection_on_steep_streets(self):
        # Filbert at Hyde, Twin Peaks, Sutro Tower, 9th & Irving, Ocean Beach.
        places = np.array(
            [
                (-122.4192, 37.8005),
                (-122.4476, 37.7525),
                (-122.4528, 37.7552),
                (-122.4663, 37.7640),
                (-122.5090, 37.7600),
            ]
        )
        drawn = project(places) * S
        level = np.column_stack(
            [
                (places[:, 0] + 122.526) * 1500 / 0.186 * S / PX,
                (37.84 - places[:, 1]) * 1080 / 0.141 * S / PY,
            ]
        )
        np.testing.assert_allclose(flat(drawn), level, atol=0.3)

    def test_ground_follows_the_same_projection(self):
        x, y = 30 * 1024, 35 * 1024
        ground = surface(x, y, 300, 300)
        spots = np.array([[10, 20], [150, 150], [290, 40]])
        np.testing.assert_allclose(
            ground[spots[:, 1], spots[:, 0]], flat(spots + [x, y]), atol=0.4
        )

    def test_cliffs_never_run_backwards(self):
        # The Marin Headlands are steeper than the drawing angle.
        ground = surface(23 * 1024, 5 * 1024, 1024, 1024)
        self.assertGreaterEqual(np.diff(ground[..., 1], axis=0).min(), -0.01)

    def test_a_leaning_roof_is_found(self):
        image = np.full((400, 400, 3), 90, "uint8")
        ring = np.array([[30, 30], [55, 30], [55, 60], [30, 60]], "f")
        lean = np.array([3.0, -1.5])
        cv2.fillPoly(image, [((ring + lean) / CELL).astype("i")], (220, 220, 220))
        with mock.patch("photo.photo", lambda: image):
            x, y, contrast = match((ring, (0, 0), 6))
        np.testing.assert_allclose([x, y], lean, atol=0.51)
        self.assertGreater(contrast, 2)


class SurveyTests(unittest.TestCase):
    def test_a_clump_of_trees_is_not_a_building(self):
        ring = np.array([[80, 80], [400, 80], [400, 400], [80, 400]], "int32")
        roof = np.full((60, 60, 4), 120, "uint8")
        leaves = roof.copy()
        leaves[..., 3] = 200
        self.assertFalse(leafy(roof, ring))
        self.assertTrue(leafy(leaves, ring))
        self.assertFalse(leafy(leaves[:20], ring))

    def test_bay_leaves_piers_lawns_and_shade_dry(self):
        water, lawn = (60, 90, 88, 45), (60, 90, 50, 160)
        shade, paving = (30, 36, 50, 20), (150, 150, 148, 140)
        seen = np.full((2200, 5000, 4), paving, "uint8")
        seen[:, 4000:] = water
        seen[100:140, 4000:4300] = paving
        seen[200:260, 3900:4000] = lawn
        seen[300:360, 3900:4000] = shade
        with (
            mock.patch("photo.np.load", lambda _: seen),
            mock.patch("photo.np.save") as save,
        ):
            bay()
        wet = save.call_args.args[1]
        self.assertTrue(wet[50, 4500] and wet[380, 4030])
        for y, x in [(120, 4100), (230, 3950), (330, 3950), (50, 3900)]:
            self.assertFalse(wet[y, x], (y, x))


class TileTests(unittest.TestCase):
    def test_neighbouring_tiles_join(self):
        for a, b, axis in [("30_35", "31_35", 1), ("30_35", "30_36", 0)]:
            one, two = (
                cv2.imread(str(OUT / f"z6/{k}.webp")).astype("f") for k in (a, b)
            )
            if axis:
                step = one[:, -1] - two[:, 0]
                usual = one[:, -1] - one[:, -2]
            else:
                step, usual = one[-1] - two[0], one[-1] - one[-2]
            self.assertLess(abs(step).mean(), 2.5 * abs(usual).mean() + 4)

    def test_every_tile_is_painted(self):
        cells = json.loads((INPUT / "cells.json").read_bytes())
        self.assertEqual(
            {f"{x}_{y}" for x, y in cells}, {p.stem for p in OUT.glob("z6/*.webp")}
        )


if __name__ == "__main__":
    unittest.main()
