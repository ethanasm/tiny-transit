"""Standalone tests for the production LiDAR assets, projection and renderer."""

import json
import unittest

import cv2
import numpy as np
from shapely import LineString, Polygon, STRtree, union_all

import king
from blocks import HEIGHT, WIDTH, Block
from city import Projection
from ferry import CLOCK
from illustration import IllustratedScene
from lidar import EXTENT, MAP, OUT, K
from outlines import towers
from render import ROOF, WALL
from scene import BLOCK, PAD, inside, panes
from snapshot import read

cv2.setNumThreads(1)


class VisibilityTests(unittest.TestCase):
    def test_raised_fitting_clears_lower_roof_but_not_nearer_wall(self):
        scene = Block.__new__(Block)
        scene.s = 1
        scene.w = scene.h = 80
        scene.ppm = scene.kz = 1
        scene.center = np.array([0, 0])
        scene.matrix = np.eye(2)
        scene.image = np.full((80, 80, 3), 188, "uint8")
        scene.height = np.full((80, 80), 4, "f")
        scene.kind = np.full((80, 80), ROOF, "uint8")
        scene.height[31:52, 20:42] = 20
        scene.height[:, 34:36] = 40
        scene.kind[:, 34:36] = WALL
        scene.fitting(20, 10, [[20, 52], [40, 52], [40, 68], [20, 68]])
        self.assertEqual(scene.height[25, 24], 30)
        self.assertEqual(scene.height[25, 35], 40)
        self.assertEqual(scene.kind[25, 35], WALL)
        self.assertTrue((scene.image[25, 35] == 188).all())
        self.assertGreater(scene.height[43, 24], 20)
        self.assertTrue((scene.image[50, 43] == 188).all())

    def test_mask_has_voids_and_no_holes_at_joins(self):
        self.assertFalse(inside(0, 0, 512).any())
        self.assertTrue(inside(10000, 10000, 512).all())
        self.assertTrue(inside(7400, 18200, 1024).all())

    def test_light_centres_have_a_single_owner(self):
        field = np.zeros((BLOCK + 2 * PAD, BLOCK + 2 * PAD), "uint8")
        for y in range(PAD + 15, PAD + 700, 24):
            field[y : y + 9, PAD - 3 : PAD + 4] = 1
            field[y : y + 9, BLOCK + PAD - 3 : BLOCK + PAD + 4] = 1
        depth = np.full((BLOCK // 4, BLOCK // 4), 12, "uint8")
        found = panes(field, 0, 0, depth)
        self.assertTrue(found)
        self.assertTrue(all(x == 0 for x, *_ in found))
        self.assertEqual(panes(field, 0, 0, depth * 0), [])


class AssetTests(unittest.TestCase):
    def load(self, key):
        return json.loads((OUT / (key + ".json")).read_bytes())

    def test_survey_excludes_street_and_freeway_centrelines(self):
        geometry = read()
        lines = [
            LineString(r[3]) for r in geometry["city"]["streets"] + geometry["decks"]
        ]
        roads = STRtree(lines)
        hits = []
        for g, h, rings in geometry["scene"]["solids"]:
            shape = Polygon(rings[0], rings[1:])
            for k in roads.query(shape):
                if shape.intersection(lines[k]).length > 0:
                    hits.append((g, h))
        self.assertEqual(hits, [])

    def test_no_building_stands_on_king_street_or_the_embarcadero(self):
        # Measure against the lanes the map draws, not the ones used to trim.
        doc = read()
        sides = [
            LineString(path)
            for name, _, _, path in king.streets(
                doc["city"]["streets"], Projection(MAP)
            )
            if name == "KING DIVIDED"
        ]
        lanes = union_all([side.buffer(king.HALF_WIDTH) for side in sides])
        # The trains run between them. A building here would dim them.
        median = Polygon([*sides[0].coords, *reversed(sides[1].coords)]).buffer(0)
        self.assertGreater(median.area, 10000)
        lanes = lanes.union(median)
        for g, z, rings in doc["scene"]["solids"]:
            overlap = Polygon(rings[0], rings[1:]).intersection(lanes).area
            self.assertLess(overlap, 0.5, (g, z))

    def test_tower_materials_stay_with_their_own_building(self):
        def slab(g, z, x, y, w, h):
            return [g, z, [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]]]

        solids = [
            slab(1, 20, 0, 0, 100, 60),  # a podium with two shafts on it
            slab(1, 170, 5, 5, 20, 20),
            slab(1, 120, 60, 5, 20, 20),
            slab(1, 176, 10, 10, 6, 6),  # plant room on the first
            slab(2, 90, 100, 0, 30, 60),  # a neighbour of another year
            slab(3, 100, 105, 5, 20, 40),  # its own top, surveyed separately
        ]
        years = [1983, 1983, 1983, 1983, 1934, 1934]
        self.assertEqual(towers(solids, [(y, "") for y in years]), [1, 1, 2, 1, 5, 5])

    def test_tall_modern_towers_are_glass(self):
        doc = read()["scene"]
        view = IllustratedScene.__new__(IllustratedScene)
        kinds = [
            view.style(g, z)[0]
            for g, z, _ in doc["solids"]
            if z > 60 and doc["looks"][g][0] >= 1958
        ]
        self.assertGreater(kinds.count("glass") / len(kinds), 0.95)

    def test_every_tile_decodes_on_shared_grid(self):
        manifest = self.load("manifest")
        self.assertEqual(self.load("extent"), EXTENT)
        for prop in ("width", "height", "origin", "georef", "tileSize", "pxPerMetre"):
            self.assertEqual(manifest[prop], MAP[prop])
        total = 0
        for z, level in enumerate(manifest["levels"]):
            self.assertEqual(
                level, {**MAP["levels"][z], "path": f"lidar/z{z}/{{col}}_{{row}}.jpg"}
            )
            for col in range(level["cols"]):
                for row in range(level["rows"]):
                    path = OUT.parent / level["path"].format(col=col, row=row)
                    rgb = cv2.imread(str(path))
                    self.assertIsNotNone(rgb, str(path))
                    self.assertEqual(
                        rgb.shape,
                        (
                            min(512, round(HEIGHT * level["scale"]) - 512 * row),
                            min(512, round(WIDTH * level["scale"]) - 512 * col),
                            3,
                        ),
                        str(path),
                    )
                    total += 1
        self.assertEqual(total, 1929)
        self.assertEqual(len(list(OUT.glob("z*/*.jpg"))), total)

    def test_panes_masks_and_waterfront(self):
        masks = {}
        for key in ("water", "occlusion"):
            meta = self.load(key)
            self.assertEqual(meta["path"], f"lidar/{key}.png")
            self.assertEqual(meta["scale"], 4)
            img = cv2.imread(str(OUT.parent / meta["path"]), cv2.IMREAD_UNCHANGED)
            self.assertEqual(img.shape, ((HEIGHT + 3) // 4, (WIDTH + 3) // 4))
            self.assertEqual(img.dtype, np.uint8)
            masks[key] = img
        self.assertEqual(self.load("occlusion")["kPxPerMetre"], K)
        occ = masks["occlusion"]
        water = masks["water"]
        self.assertFalse(np.any((occ > 0) & (water > 0)))
        self.assertGreater(np.count_nonzero(water), 100000)
        self.assertGreater(np.count_nonzero(occ), 1000000)
        self.assertEqual(water[22400 // 4, 6850 // 4], 0)
        self.assertGreater(occ[CLOCK[1] // 4, CLOCK[0] // 4], 30)
        lights = self.load("windows")
        self.assertEqual((lights["width"], lights["height"]), (WIDTH, HEIGHT))
        self.assertIn(CLOCK, lights["panes"])
        self.assertGreater(len(lights["panes"]), 5000)
        for x, y, w, h, drop, tone in lights["panes"]:
            self.assertTrue(0 <= x < WIDTH and 0 <= y < HEIGHT)
            self.assertTrue(
                0 < w <= 40 and 0 < h <= 40 and abs(drop) <= w and 0 <= tone <= 4
            )
            self.assertGreater(occ[y // 4, x // 4], 0)


if __name__ == "__main__":
    unittest.main()
