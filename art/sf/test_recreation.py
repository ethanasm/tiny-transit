"""Artwork tests using small synthetic paths and playing fields."""

import json
import unittest
from pathlib import Path

import numpy as np
from recreation import CLAY, TURF, draw_recreation, path_style


class Block:
    def __init__(self, records, x=0):
        self.origin = np.int32([x, 0])
        self.image = np.zeros((320, 480, 3), np.uint8)
        self.lawn = np.full((320, 480), 255, np.uint8)
        self.reserved = np.zeros_like(self.lawn)
        self.items = records

    def records(self, name):
        for points, *attrs in self.items.get(name, []):
            yield np.int32(points) - self.origin, *attrs


def box(x, y, w, h):
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]


class RecreationTests(unittest.TestCase):
    def test_paths_skip_existing_crossings_and_hidden_driveways(self):
        for tags in [
            {"highway": "footway", "footway": "crossing"},
            {"highway": "footway", "footway": "sidewalk"},
            {"highway": "service", "tunnel": "yes"},
            {"highway": "service", "covered": "yes"},
        ]:
            self.assertIsNone(path_style(tags))
        self.assertEqual(
            path_style({"highway": "service", "service": "parking_aisle"}),
            ("drive", 24),
        )
        self.assertEqual(path_style({"highway": "path"}), ("trail", 9))

    def test_pitch_and_paths_clear_their_tree_masks_and_join_across_tiles(self):
        records = {
            "rec_path": [
                ([[0, 26], [560, 26]], "drive", 24),
                ([[0, 63], [560, 63]], "walk", 12),
            ],
            "rec_ground": [[box(100, 100, 380, 168), "pitch", "soccer", [], 6]],
        }
        left, right = Block(records), Block(records, 195)
        draw_recreation(left)
        draw_recreation(right)
        np.testing.assert_array_equal(left.image[:, 218:440], right.image[:, 23:245])
        for y in (26, 63, 185):
            self.assertEqual(left.reserved[y, 155], 255)
            self.assertEqual(left.lawn[y, 155], 0)
        self.assertEqual(left.reserved[290, 155], 0)
        self.assertGreater(left.image[185, 290, 0], 200)  # midfield line
        self.assertLess(left.image[185, 275, 0], 150)

    def test_track_respects_the_infield_and_both_tennis_courts_have_nets(self):
        outer, inner = box(16, 12, 398, 296), box(60, 56, 310, 208)
        records = {
            "rec_ground": [
                [outer, "track", "running", [inner], 6],
                [box(102, 94, 220, 66), "pitch", "tennis", [], 6],
                [box(102, 170, 220, 66), "pitch", "tennis", [], 6],
            ]
        }
        block = Block(records)
        draw_recreation(block)
        np.testing.assert_array_equal(block.image[196, 83], TURF)
        self.assertTrue(np.any(np.all(block.image[130, 20:58] == CLAY, axis=1)))
        for y in (115, 191):
            self.assertGreater(block.image[y, 212, 0], 190)
            self.assertLess(block.image[y, 190, 0], 100)
        self.assertEqual(block.reserved[155, 80], 255)
        self.assertEqual(block.lawn[155, 80], 0)


BLOCKS = Path(__file__).resolve().parents[2] / ".local/coverage/blocks"


@unittest.skipUnless(
    (BLOCKS / "17_33.json").exists(), "Requires the local All SF block index"
)
class SurveyTests(unittest.TestCase):
    def test_polo_field_cox_stadium_and_west_portal(self):
        def sports(cell):
            return json.loads((BLOCKS / f"{cell}.json").read_bytes())["rec_ground"]

        polo = sports("17_33")
        self.assertTrue(
            any(
                kind == "track" and sport == "horse_racing"
                for _, kind, sport, *_ in polo
            )
        )
        self.assertTrue(any(sport == "soccer" for _, _, sport, *_ in polo))
        self.assertTrue(
            any(
                sport == "running" and holes and lanes == 8
                for _, _, sport, holes, lanes in sports("23_55")
            )
        )
        self.assertEqual(
            sum(sport == "tennis" for _, _, sport, *_ in sports("30_46")), 1
        )
        self.assertEqual(
            sum(sport == "tennis" for _, _, sport, *_ in sports("31_48")), 2
        )
