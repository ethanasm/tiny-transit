"""One shading for the open water at every zoom."""

import numpy as np


def ocean(rows):
    """RGB of the sea at positions down the 1080-unit map, brighter to the north."""
    y = np.asarray(rows, "f")[..., None] / 1080
    return np.float32([145, 207, 217]) - y * np.float32([49, 39, 24])
