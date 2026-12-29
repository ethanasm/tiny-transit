"""Sparse tile packing with synthetic cells, independent of survey downloads."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import cv2
import numpy as np
from fringe import headlands
from pyramid import build, coarse_levels, coverage, filename, size
from sea import ocean
from shapely import Point


def sea_at(row):
    return ocean(row)[::-1]


class PyramidTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.out = Path(temp.name)
        (self.out / "z6").mkdir()
        self.cells = self.out / "cells.json"
        self.manifest = self.out / "detail.json"
        self.manifest.write_text("previous")

    def write(self, cell, bgr):
        w, h = size(6, cell)
        img = np.full((h, w, 3), bgr, np.uint8)
        self.assertTrue(cv2.imwrite(str(self.out / "z6" / filename(cell)), img))

    def base(self, z, cell, bgr):
        folder = self.out / f"z{z}"
        folder.mkdir(exist_ok=True)
        width, height = size(z + 1, cell)
        path = folder / f"{cell[0]}_{cell[1]}.jpg"
        self.assertTrue(
            cv2.imwrite(str(path), np.full((height // 2, width // 2, 3), bgr, np.uint8))
        )
        return path

    def test_headlands_join_coast_segments_and_keep_offshore_rocks(self):
        west = [(-122.53, 37.825), (-122.50, 37.824)]
        east = [west[-1], (-122.48, 37.83), (-122.48, 37.85)]
        rock = [(-122.5, 37.82), (-122.49, 37.82), (-122.5, 37.823)]
        land = headlands([east, rock + rock[:1], west])
        self.assertTrue(any(p.contains(Point(-122.51, 37.83)) for p in land))
        self.assertTrue(any(p.contains(Point(-122.498, 37.821)) for p in land))
        self.assertFalse(any(p.contains(Point(-122.51, 37.82)) for p in land))
        with self.assertRaisesRegex(ValueError, "Incomplete Marin"):
            headlands([west])

    def test_every_coarse_zoom_comes_from_the_same_picture(self):
        old, land = (197, 188, 137), (90, 164, 80)
        for x in range(12):
            for y in range(9):
                self.base(2, (x, y), old)
        stage = self.out / "stage"
        (stage / "z2").mkdir(parents=True)
        path = self.base(2, (4, 2), land)
        path.rename(stage / "z2/4_2.jpg")
        self.base(2, (4, 2), old)
        coarse_levels(self.out, stage)
        # The new tile lies at 512-640, 256-384 on the 1500 x 1080 map.
        for name, x, y in [("overview.jpg", 576, 320), ("z0/1_0.jpg", 64, 320)]:
            image = cv2.imread(str(stage / name))
            np.testing.assert_allclose(image[y, x], land, atol=5)
            np.testing.assert_allclose(image[y, x + 100], old, atol=5)
        image = cv2.imread(str(stage / "z1/2_1.jpg"))
        np.testing.assert_allclose(image[128, 128], land, atol=5)
        self.assertEqual(len(list((stage / "z1").iterdir())), 30)
        self.assertEqual(len(list((stage / "z0").iterdir())), 9)

    def test_quadrants_water_dimensions_and_index_order(self):
        self.cells.write_text("[[1,1],[0,0],[93,67]]")
        for cell in [(0, 0), (23, 16)]:
            self.base(3, cell, (218, 209, 145))
            self.base(2, (cell[0] // 2, cell[1] // 2), (218, 209, 145))
        self.write((0, 0), (20, 40, 200))
        self.write((1, 1), (100, 180, 70))
        self.write((93, 67), (25, 200, 200))
        self.assertEqual(build(self.out, self.cells, 2), {4: 2, 5: 2, 6: 3})
        self.assertEqual(
            json.loads(self.manifest.read_text())["levels"],
            [
                {"z": 4, "tiles": ["0_0", "23_16"]},
                {"z": 5, "tiles": ["0_0", "46_33"]},
                {"z": 6, "tiles": ["0_0", "1_1", "93_67"]},
            ],
        )
        middle = cv2.imread(str(self.out / "z5/0_0.webp"))
        np.testing.assert_allclose(middle[100, 100], [20, 40, 200], atol=5)
        np.testing.assert_allclose(middle[900, 900], [100, 180, 70], atol=5)
        np.testing.assert_allclose(middle[100, 900], sea_at(100 / 32), atol=5)
        np.testing.assert_allclose(middle[900, 100], sea_at(900 / 32), atol=5)
        self.assertEqual(
            cv2.imread(str(self.out / "z5/46_33.webp")).shape, (768, 896, 3)
        )
        edge = cv2.imread(str(self.out / "z4/23_16.webp"))
        self.assertEqual(edge.shape, (896, 448, 3))
        np.testing.assert_allclose(edge[-32, -32], [25, 200, 200], atol=7)
        np.testing.assert_allclose(
            edge[300, 245], sea_at((16 * 1024 + 300) / 16), atol=5
        )

        self.assertEqual(
            cv2.imread(str(self.out / "z3/23_16.jpg")).shape, (448, 224, 3)
        )
        small = cv2.imread(str(self.out / "z2/11_8.jpg"))
        self.assertEqual(small.shape, (224, 368, 3))
        np.testing.assert_allclose(small[-16, -16], [25, 200, 200], atol=10)
        np.testing.assert_allclose(small[32, 32], [218, 209, 145], atol=4)

    def test_dense_ocean_and_overview_stay_in_place(self):
        self.cells.write_text("[[3,0]]")
        land = (90, 164, 80)
        sea = sea_at(0)
        self.write((3, 0), land)
        self.base(3, (0, 0), sea)
        self.base(2, (0, 0), sea)
        untouched = [
            self.base(z, cell, sea)
            for z, cell in [(1, (0, 0)), (3, (1, 0)), (2, (1, 0))]
        ]
        before = [path.read_bytes() for path in untouched]
        build(self.out, self.cells)
        self.assertEqual([path.read_bytes() for path in untouched], before)
        for z, name, scale in [
            (4, "0_0.webp", 1),
            (3, "0_0.jpg", 2),
            (2, "0_0.jpg", 4),
        ]:
            tile = cv2.imread(str(self.out / f"z{z}" / name))
            np.testing.assert_allclose(
                tile[128 // scale, 1024 // scale - 4], land, atol=8
            )
            np.testing.assert_allclose(
                tile[600 // scale, 1024 // scale - 4], sea, atol=8
            )
            np.testing.assert_allclose(
                tile[600 // scale, 600 // scale], sea_at(37), atol=8
            )

    def test_missing_extra_or_malformed_tiles_do_not_replace_index(self):
        self.cells.write_text("[[0,0]]")
        with self.assertRaisesRegex(ValueError, "Missing 1"):
            build(self.out, self.cells)
        path = self.out / "z6/0_0.webp"
        self.assertTrue(cv2.imwrite(str(path), np.zeros((8, 8, 3), np.uint8)))
        with self.assertRaisesRegex(ValueError, "1024x1024"):
            build(self.out, self.cells)
        self.write((1, 1), (10, 20, 30))
        with self.assertRaisesRegex(ValueError, "extra 1"):
            build(self.out, self.cells)
        self.assertEqual(self.manifest.read_text(), "previous")
        self.assertFalse((self.out / "z5").exists())

    def test_rejects_empty_duplicate_and_out_of_range_cells(self):
        for value in ("[]", "[[1,1],[1,1]]", "[[-1,0]]", "[[94,0]]", "[[0,68]]"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.cells.write_text(value)
                coverage(self.cells)
