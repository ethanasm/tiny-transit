"""Offline checks for the illustrated corridor, using only committed inputs."""

import unittest

import numpy as np

import ballpark
from aerial import tone
from city import WATER
from illustration import IllustratedScene, survey
from lidar import BOXES, MAP, A, B, K
from plazas import PLAZA
from render import TREE
from salesforce import S
from scene import FOG
from snapshot import read
from surfaces import grade, noise
from tile_lidar import lift


class IllustrationTests(unittest.TestCase):
    def test_every_drawn_cell_has_a_survey_reading(self):
        step, plants, rgb, light, valid = survey()
        covered = np.zeros_like(valid)
        for l, t, r, b in BOXES:
            covered[
                t // step : (b + step - 1) // step, l // step : (r + step - 1) // step
            ] = True
        np.testing.assert_array_equal(covered, valid)
        for grid in (plants, rgb, light):
            self.assertEqual(grid.shape[:2], valid.shape)

    def test_ballpark_excludes_canopy_even_at_block_edge(self):
        def block(y):
            view = IllustratedScene.__new__(IllustratedScene)
            view.x, view.y = 200, y
            view.kz = K * S
            view.ppm = MAP["pxPerMetre"] * S
            view.w, view.h, view.s = 690 * S, 360 * S, S
            view.matrix, view.center = A * S, (B - [view.x, view.y]) * S
            view.image = np.zeros((view.h, view.w, 3), "uint8")
            view.kind = np.zeros(view.image.shape[:2], "uint8")
            view.height = np.full(view.kind.shape, 7.2, "f")
            ballpark.landmark(view)
            before = view.image.copy()
            # Include a spurious planting record on the grass plus an
            # adjacent crown that could otherwise bleed over the fence.
            trees = [(540, 19596), (806, 19422), (550, 19855)]
            view.data = {
                "trees": [
                    [*en, 25] for en in (np.array(trees) - B) @ np.linalg.inv(A.T)
                ]
            }
            protected = view.kind == PLAZA
            view.foliage()
            np.testing.assert_array_equal(before[protected], view.image[protected])
            return view

        north, south = block(19300), block(19500)
        np.testing.assert_array_equal(north.image[200 * S :], south.image[: 160 * S])
        field = np.s_[90 * S : 310 * S, 235 * S : 630 * S]
        self.assertTrue((north.kind[field] == PLAZA).all())
        self.assertFalse((north.kind[field] == TREE).any())
        self.assertTrue((north.height[field] == 0).all())
        # Clay infield, green outfield and bright bases.
        np.testing.assert_array_equal(
            north.image[162 * S, 390 * S], grade(np.uint8(ballpark.CLAY))
        )
        self.assertGreater(
            north.image[260 * S, 300 * S, 1], north.image[260 * S, 300 * S, 0]
        )
        np.testing.assert_array_equal(
            north.image[78 * S, 431 * S], grade(np.uint8(ballpark.CHALK))
        )

    def test_shadow_turns_grey_and_brick_stays_warm(self):
        shadow, brick, white = tone(
            np.uint8([[[28, 42, 88], [150, 92, 108], [250, 251, 255]]])
        )[0]
        self.assertLess(np.ptp(shadow), 18)
        self.assertGreater(shadow.mean(), 90)
        self.assertGreater(brick[0], brick[1] + 20)
        self.assertLessEqual(brick[2], brick[1])
        self.assertLess(white.max(), 240)

    def test_lift_brightens_the_city_but_not_the_bay_or_blank_ground(self):
        img = np.empty((8, 24, 3), "uint8")
        img[:, :8], img[:, 8:16], img[:, 16:] = WATER, FOG, (120, 110, 100)
        bay = np.zeros((2, 6), "uint8")
        bay[:, :2] = 255
        out = lift(img, bay)
        np.testing.assert_array_equal(out[:, :6], img[:, :6])
        np.testing.assert_array_equal(out[:, 8:16], img[:, 8:16])
        self.assertTrue((out[:, 16:] > img[:, 16:]).all())

    def test_grain_matches_at_a_block_edge(self):
        left, right = noise(1024, 40, 200, 30, S), noise(1074, 40, 100, 30, S)
        np.testing.assert_array_equal(left[:, 100:], right)

    def test_every_solid_has_a_lean_a_look_and_a_wall_colour(self):
        scene = read()["scene"]
        count = len(scene["solids"])
        self.assertGreater(count, 10000)
        self.assertLess(count, 65535)
        for key in ("lean", "looks", "wall"):
            self.assertEqual(len(scene[key]), count)
        self.assertEqual([row[0] for row in scene["solids"]], list(range(count)))
        # A roof can only be displaced in proportion to its height.
        z = np.array([row[1] for row in scene["solids"]])
        reach = np.hypot(*np.array(scene["lean"]).T)
        self.assertTrue((reach <= 0.56 * z + 4).all())

    def test_levels_of_a_tower_share_materials(self):
        data = read()["scene"]
        tower, solids = data["tower"], data["solids"]
        self.assertEqual(len(tower), len(solids))
        view = IllustratedScene.__new__(IllustratedScene)
        stacked = 0
        for g, shaft in enumerate(tower):
            self.assertEqual(tower[shaft], shaft)
            if g != shaft and solids[g][1] > 0.45 * solids[shaft][1]:
                a, b = view.style(g, solids[g][1]), view.style(shaft, solids[shaft][1])
                self.assertEqual(a[0], b[0])
                np.testing.assert_array_equal(a[1], b[1])
                stacked += 1
        self.assertGreater(stacked, 500)

    def test_caltrain_shelters_clear_adjacent_streets(self):
        import caltrain

        view = IllustratedScene.__new__(IllustratedScene)
        view.x, view.y = caltrain.X - 10, caltrain.Y + 600
        view.w, view.h = (caltrain.W + 20) * S, 300 * S
        view.image = np.zeros((view.h, view.w, 3), "uint8")
        view.kind = np.zeros(view.image.shape[:2], "uint8")
        view.height = np.zeros(view.kind.shape, "f")
        caltrain.landmark(view)
        self.assertTrue((view.kind[: 240 * S, 10 * S : -10 * S] == PLAZA).all())
        self.assertFalse(view.image[:, : 10 * S].any() or view.image[242 * S :].any())
        for x in range(50, 450, 78):
            self.assertEqual(view.height[10 * S, x * S], 5)
            self.assertEqual(view.height[55 * S, x * S], 0)
            self.assertEqual(view.height[110 * S, x * S], 10)
