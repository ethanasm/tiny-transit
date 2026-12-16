"""West corridor geometry and depth, with extra checks against restored surveys."""

import unittest
from types import SimpleNamespace
from unittest.mock import patch

import cv2
import numpy as np
from shapely import Polygon

import west
from city import DATA, load_city
from lidar import TMP, A, B, K
from parcels import lots
from plazas import PLAZA


class WestTests(unittest.TestCase):
    def test_replace_broken_store_and_its_fittings_only(self):
        old = west.world(west.rect(56, 23, 20, 23)).tolist()
        neighbour = west.world(west.rect(-58, 20, 15, 15)).tolist()
        view = SimpleNamespace(
            x=10240,
            y=5120,
            w=2048,
            h=2048,
            s=2,
            data={
                "solids": [(1, 7, [old]), (2, 8, [neighbour])],
                "equipment": [(7, 1, old), (8, 1, neighbour)],
            },
        )
        with patch.object(west, "missing_houses", return_value=[]):
            west.prepare(view)
        solids = view.data["solids"]
        self.assertNotIn((1, 7, [old]), solids)
        self.assertIn((2, 8, [neighbour]), solids)
        self.assertNotIn((7, 1, old), view.data["equipment"])
        self.assertIn((8, 1, neighbour), view.data["equipment"])
        store = [Polygon(r[0]) for g, z, r in solids if g == west.SHOP]
        self.assertTrue(any(p.contains(Polygon(old)) for p in store))

    def test_parking_deck_respects_depth_and_tile_edges(self):
        deck = next(p for p in west.surfaces() if p.z)
        u, v = west.world([-427, 100]) @ A.T + B - [0, K * deck.z]

        def panel(x):
            view = SimpleNamespace(
                x=int(u) + x,
                y=int(v) - 32,
                w=128,
                h=128,
                s=2,
                height=np.zeros((128, 128), "f"),
                kind=np.zeros((128, 128), "uint8"),
                image=np.zeros((128, 128, 3), "uint8"),
            )
            view.height[:32] = 20
            west.landmark(view)
            self.assertTrue((view.kind[:32] == 0).all())
            self.assertTrue((view.kind[32:] == PLAZA).all())
            return view.image

        np.testing.assert_array_equal(panel(-32)[:, 64:], panel(0)[:, :64])

    @unittest.skipUnless(DATA.exists(), "requires local streets")
    def test_parking_and_courts_clear_of_roadway(self):
        _, roads, streets, *_ = load_city()
        for p in west.surfaces():
            edges, _ = cv2.findContours(
                p.mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
            )
            for edge in edges:
                xy = edge[:, 0, :] / west.SCALE + p.origin + [0, p.z * K]
                surface = Polygon((xy - B) @ np.linalg.inv(A.T))
                for j in streets.query(surface):
                    self.assertFalse(roads[j].area.intersects(surface))

    @unittest.skipUnless(
        DATA.exists() and (TMP / "buildings.json").exists(), "requires local survey"
    )
    def test_inferred_houses_stay_inside_their_parcels(self):
        houses = west.missing_houses()
        self.assertTrue(houses)
        for g, _, rings in houses:
            self.assertTrue(lots().geometries[g - 1].contains(Polygon(rings[0])))


if __name__ == "__main__":
    unittest.main()
