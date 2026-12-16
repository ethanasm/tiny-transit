"""Offline checks for the illustrated corridor, using only committed inputs."""

import unittest

import numpy as np
from shapely import Polygon, STRtree, box, union_all

import ballpark
from illustration import IllustratedScene, survey
from lidar import BOXES, A, B, K
from parcels import split
from plazas import PLAZA
from render import TREE
from salesforce import S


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

    def test_split_keeps_courtyard_edges_and_ignores_duplicate_lots(self):
        roof = box(0, 0, 28, 12).difference(box(4, 4, 6, 6))
        row = (17, 9, [list(r.coords)[:-1] for r in [roof.exterior, *roof.interiors]])
        left, right = box(0, 0, 12, 12), box(12, 0, 27, 12)
        self.assertEqual(split(row, STRtree([left, left])), [row])
        pieces = split(row, STRtree([left, left, right]))
        self.assertEqual(len(pieces), 3)
        self.assertEqual(len({g for g, _, _ in pieces}), 3)
        self.assertTrue(all(z == 9 for _, z, _ in pieces))
        polygons = [Polygon(r[0], r[1:]) for _, _, r in pieces]
        self.assertTrue(union_all(polygons).equals(roof))
        self.assertEqual(sum(p.area for p in polygons), roof.area)

    def test_ballpark_excludes_canopy_even_at_block_edge(self):
        def block(y):
            view = IllustratedScene.__new__(IllustratedScene)
            view.x, view.y = 200, y
            view.kz = K * S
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
        np.testing.assert_array_equal(north.image[162 * S, 390 * S], ballpark.CLAY)
        self.assertGreater(
            north.image[260 * S, 300 * S, 1], north.image[260 * S, 300 * S, 0]
        )
        np.testing.assert_array_equal(north.image[78 * S, 431 * S], ballpark.CHALK)

    def test_skylights_register_across_a_crop(self):
        view = IllustratedScene.__new__(IllustratedScene)
        view.s, view.kz, view.x, view.y = S, K * S, 9200, 20700

        def roof(start, width):
            tile = np.zeros((200, width, 3), "uint8")
            mask = np.ones(tile.shape[:2], bool)
            view.roof_finish(tile, mask, mask * 5.0, start, 0, 0, 0, 400, 200, 74, 5)
            return tile

        full = roof(0, 400)
        np.testing.assert_array_equal(full[:, 61:321], roof(61, 260))
        self.assertTrue(np.any(np.all(full == (103, 146, 162), axis=2)))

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
