"""Regression checks for freeway interchanges and illustrated spans."""

import unittest

import numpy as np
from highways import DATA, attributes, draw_decks, index_decks
from streets import ASPHALT


class Panel:
    def __init__(self, rows, origin=(0, 0), size=320):
        self.rows = rows
        self.origin = np.int32(origin)
        self.image = np.zeros((size, size, 3), np.uint8)

    def records(self, name):
        for p, *attrs in self.rows.get(name, []):
            yield np.int32(p) - self.origin, *attrs


class HighwayTests(unittest.TestCase):
    def test_only_visible_motorways_and_surface_overpasses(self):
        self.assertIsNone(attributes({"highway": "primary"}))
        self.assertIsNone(attributes({"highway": "motorway", "tunnel": "yes"}))
        self.assertEqual(
            attributes({"highway": "motorway_link"}), (0, 1, "motorway_link")
        )
        self.assertEqual(
            attributes({"highway": "motorway", "layer": "3", "lanes": "5"}),
            (3, 5, "motorway"),
        )
        self.assertEqual(
            attributes({"highway": "primary", "bridge": "yes"}), (1, 2, "street")
        )

    def test_geneva_over_i280_regardless_of_input_order(self):
        bridge = ([[10, 160], [310, 160]], 1, 45, 2, "street")
        freeway = ([[160, 0], [160, 320]], 0, 83, 4, "motorway")
        for rows in ([bridge, freeway], [freeway, bridge]):
            panel = Panel({"deck": rows})
            draw_decks(panel)
            self.assertTrue(np.all(panel.image[165, 30:290] == ASPHALT))
            self.assertFalse(np.all(panel.image[70, 160] == ASPHALT))

    def test_ramp_joins_cross_street_at_grade(self):
        ramp = ([[100, 0], [100, 170]], 0, 45, 2, "motorway_link")
        road = ([[0, 160], [320, 160]], 54)
        panel = Panel({"deck": [ramp], "road": [road]})
        draw_decks(panel)
        self.assertTrue(np.all(panel.image[160, 60:140] == ASPHALT))

    def test_padded_tile_has_same_paint_as_larger_atlas(self):
        rows = {
            "deck": [
                (
                    [[0, 210], [136, 176], [256, 186], [320, 233]],
                    2,
                    45,
                    2,
                    "motorway_link",
                ),
                ([[111, 0], [175, 320]], 1, 83, 4, "motorway"),
            ]
        }
        big, tile = Panel(rows), Panel(rows, (52, 40), 232)
        draw_decks(big)
        draw_decks(tile)
        np.testing.assert_array_equal(
            big.image[112:200, 124:212], tile.image[72:-72, 72:-72]
        )

    @unittest.skipUnless(
        (DATA / "decks.json").exists(), "Requires the optional OSM extract"
    )
    def test_all_illustrated_landfalls_meet_a_motorway(self):
        import downtown
        from blocks_data import Index
        from shapely import LineString, Point

        index = Index()
        index_decks(index)
        lines = {
            id(p): LineString(p)
            for tile in index.rows.values()
            for p, _, _, _, kind in tile["deck"]
            if kind == "motorway"
        }
        for span in [downtown.GATE, downtown.BAY, downtown.EAST]:
            for p in span:
                if p[0] < 1500 * 64:
                    self.assertLess(
                        min(line.distance(Point(p)) for line in lines.values()), 80
                    )
            self.assertGreater(
                min(line.distance(Point(span.mean(axis=0))) for line in lines.values()),
                300,
            )


if __name__ == "__main__":
    unittest.main()
