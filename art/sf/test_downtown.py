"""Projection and render checks for the detailed city landmarks."""

import unittest
from pathlib import Path

import cv2 as cv
import numpy as np

COVERAGE = Path(__file__).resolve().parents[2] / ".local/coverage"


@unittest.skipUnless(
    all(
        (COVERAGE / f"{x}-{y}.png").exists()
        for x in range(653, 657)
        for y in range(1582, 1585)
    ),
    "Requires local elevation tiles for the high-resolution render",
)
class LandmarkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import downtown

        cls.map = downtown

    def test_bus_bridge_lands_on_freeway_and_terminal(self):
        d = self.map
        # Projected DataSF centreline beneath the west end of the bus bridge.
        segment = np.int32([(68425, 27030), (66473, 28643)])
        offset = abs(cv.pointPolygonTest(segment, tuple(d.BUS[0]), True))
        self.assertLess(offset, 37)
        self.assertGreater(
            cv.pointPolygonTest(d.ints(d.PARK), tuple(d.BUS[-1]), True), 0
        )

    def test_exclusions_follow_landmarks(self):
        d = self.map
        for landmark in [
            d.FIELD.mean(0),
            d.STATION.mean(0),
            d.PARK.mean(0),
            d.TOWER,
            d.FERRY.mean(0),
        ]:
            with self.subTest(landmark=landmark):
                self.assertTrue(
                    any(
                        cv.pointPolygonTest(p, tuple(landmark), False) > 0
                        for p in d.exclusions()
                    )
                )

    def test_clock_tower_and_wings_are_continuous_across_tiles(self):
        d = self.map
        land = (237, 222, 191)

        def render(x, y, size):
            img = np.full((size, size, 3), land, np.uint8)
            d.draw(img, x, y)
            return img

        x, y = 66 * 1024, 20 * 1024
        atlas = render(x, y, 2048)
        for dx in (0, 1024):
            for dy in (0, 1024):
                tile = render(x + dx, y + dy, 1024)
                np.testing.assert_array_equal(
                    tile, atlas[dy : dy + 1024, dx : dx + 1024]
                )
        base = d.FERRY[:2].mean(0)
        for height in (30, 220, 310):
            u, v = d.ints(base - [x, y + height])
            chip = atlas[v - 20 : v + 20, u - 20 : u + 20]
            self.assertGreater(np.std(chip), 20)

    def test_waterfront_shelters_keep_clear_of_both_tracks(self):
        from types import SimpleNamespace

        from waterfront import FRONT, U, V, is_plaza_tree, waterfront

        origin = self.map.ints(FRONT) - [512, 512]
        self.assertTrue(is_plaza_tree(*(FRONT + 302 * U - 91 * V)))
        self.assertFalse(is_plaza_tree(*(FRONT + 302 * U - 351 * V)))
        img = np.zeros((1024, 1024, 3), np.uint8)
        block = SimpleNamespace(
            x=origin[0], y=origin[1], image=img, records=lambda _: []
        )
        waterfront(block)
        for u, platform, rail in [(-215, -181, -196), (105, -234, -217)]:
            x, y = self.map.ints(FRONT + u * U + platform * V - origin)
            self.assertTrue(img[y, x].any())
            x, y = self.map.ints(FRONT + u * U + rail * V - origin)
            self.assertFalse(img[y, x].any())

    def test_bridge_decks_cover_surveyed_axes(self):
        d = self.map
        for axis in (d.GATE, d.BAY, d.EAST):
            for t in (0.03, 0.5, 0.87):
                x, y = d.ints(axis[0] + t * (axis[1] - axis[0]))
                img = np.zeros((256, 256, 3), np.uint8)
                d.draw(img, x - 128, y - 128)
                self.assertTrue(img[128, 128].any())
                self.assertGreater(np.std(img), 20)

    def test_no_ink_outside_landmarks(self):
        img = np.zeros((256, 256, 3), np.uint8)
        self.map.draw(img, 0, 0)
        self.assertFalse(img.any())


if __name__ == "__main__":
    unittest.main()
