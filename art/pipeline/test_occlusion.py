import unittest
import numpy as np
from occlusion import footprint


class CourtyardTest(unittest.TestCase):
    def test_part_preserves_courtyard_inside_solid_parent(self):
        def square(a, b):
            return np.array([[a, a], [b, a], [b, b], [a, b]], np.int32)

        def shift(points):
            return points * 16

        size = (24, 24)
        part = ([square(5, 15)], [square(8, 12)])
        parent = footprint(size, [square(1, 20)], [], [part], shift)
        child = footprint(size, *part, [], shift)
        self.assertEqual(parent[3, 3], 1)
        self.assertEqual(parent[6, 6], 0)
        self.assertEqual(child[6, 6], 1)
        self.assertEqual((parent | child)[10, 10], 0)
