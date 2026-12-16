"""Offline checks for the elevated street artwork and its block seams."""

import unittest

import numpy as np

from bay_bridge import axis
from freeways import BUS, ROAD, WHITE, YELLOW, approaches, draw, on_deck


def crop(x, y, w, h):
    image = np.zeros((h, w, 3), "uint8")
    water = np.ones((h, w), "uint8")
    draw(x, y, image, water, 1)
    return image, water


class FreewayTests(unittest.TestCase):
    def test_busway_starts_under_i80_and_meets_cable_stays(self):
        image, water = crop(4900, 20000, 2900, 530)
        bus = next(deck for level in approaches() for deck in level if deck.bus)
        x, y = np.rint(bus.xy - [4900, 20000]).astype(int).T
        self.assertFalse(water[y, x].any())
        self.assertTupleEqual(tuple(image[y[0], x[0]]), ROAD)
        # No gaps, even on the shared stretch alongside the Fremont exit.
        self.assertTrue((image[y[x > 250], x[x > 250]] == YELLOW).all())
        # The existing cable stays start at (7735, 20360), running due east.
        self.assertTrue((image[360, 2800:2840] == YELLOW).all())
        self.assertTrue((image[[340, 380], 2835] == BUS).all())

    def test_upper_deck_survives_underpass_and_tracks_bridge_trusses(self):
        image, water = crop(4620, 21100, 840, 4112)
        through = approaches()[1][-1]
        y = np.arange(21100, 25212)
        x = np.interp(y, through.xy[:, 1], through.xy[:, 0])
        self.assertTrue(np.allclose(x[660:], [axis(i) for i in y[660:]], atol=1.5))
        # No ground, water, or crossing lane stripes at the center, including
        # the Harrison Street loop which passes below the westbound deck.
        center = x.round().astype(int) - 4620
        self.assertFalse(water[y - 21100, center].any())
        self.assertTrue((image[y - 21100, center] == ROAD).all())
        # Only four dividers, without a second set from the lower roadway.
        rows = image[2200:2280, center[2240] - 42 : center[2240] + 42]
        lines = np.all(rows == WHITE, axis=-1)
        self.assertEqual(
            np.count_nonzero(lines[:, 1:] & ~lines[:, :-1], axis=1).max(), 4
        )

    def test_block_seam_keeps_paint_phase(self):
        whole, _ = crop(4800, 20100, 800, 800)
        right, _ = crop(5100, 20100, 500, 800)
        np.testing.assert_array_equal(
            whole[100:-100, 400:700], right[100:-100, 100:400]
        )

    def test_foliage_clearance_follows_the_deck(self):
        self.assertTrue(on_deck(7326, 21200))
        self.assertTrue(on_deck(4585, 17510))
        self.assertTrue(on_deck(7700, 20360))
        self.assertFalse(on_deck(4650, 20950))
        self.assertFalse(on_deck(5100, 8000))
