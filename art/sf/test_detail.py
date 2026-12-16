"""Check divided approaches, full-depth coverage and artwork outside downtown."""

import json
import unittest
from pathlib import Path

import cv2 as cv
import numpy as np
from fringe import MARIN_CELLS
from streets import arms, combined

ROOT = Path(__file__).resolve().parents[2] / "web/public/sf"


class CloseupTests(unittest.TestCase):
    def test_divided_road_crosses_once_per_side(self):
        # Northbound and southbound lanes fork at the intersection.
        paths = [
            (np.int32([[0, 0], [s * 31, 68], [s * 31, 220]]), 70, False, True, "19TH")
            for s in (-1, 1)
        ]
        approaches = list(combined(arms(paths)[(0, 0)]))
        self.assertEqual(len(approaches), 1)
        u, _, width, _, _, offset = approaches[0]
        np.testing.assert_allclose(u, [0, 1])
        self.assertEqual(width, 132)
        self.assertAlmostEqual(offset, 0)

    def test_shipped_detail_manifest(self):
        levels = json.loads((ROOT / "detail.json").read_bytes())["levels"]
        self.assertEqual([l["z"] for l in levels], [4, 5, 6])
        prev = None
        for layer in levels:
            actual = {p.stem for p in (ROOT / f"z{layer['z']}").glob("*.webp")}
            self.assertCountEqual(layer["tiles"], actual)
            if prev is not None:
                self.assertEqual(
                    prev,
                    {
                        f"{int(x) // 2}_{int(y) // 2}"
                        for x, y in (n.split("_") for n in actual)
                    },
                )
            prev = actual
        self.assertTrue({f"{x}_{y}" for x, y in MARIN_CELLS} <= prev)
        # Same deep zoom through the Sunset, Golden Gate Park, Bayview,
        # Balboa Park, the Mission, Lake Merced, downtown and the islands.
        for cell in (
            "13_37",
            "16_33",
            "71_53",
            "39_56",
            "54_37",
            "18_58",
            "66_21",
            "23_7",
            "79_6",
        ):
            with self.subTest(cell=cell):
                self.assertIn(cell, prev)
                image = cv.imread(str(ROOT / f"z6/{cell}.webp"))
                self.assertEqual(image.shape, (1024, 1024, 3))
                self.assertGreater(np.std(image.astype(float), axis=(0, 1)).mean(), 6)
