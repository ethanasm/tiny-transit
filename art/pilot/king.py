"""Draw the divided street along Oracle Park in the common map projection."""

from functools import lru_cache

import numpy as np
from shapely import LineString

# Between Fifth and Second, DataSF connects both carriageways to one routing
# node per crossing. Drawing those connectors literally makes an X at every
# intersection. Follow the median instead, with one tangent into the bend.
HALF_SPACING = 13
HALF_WIDTH = 5.6


@lru_cache(maxsize=1)
def median():
    start = np.array([1387, 16378])
    end = np.array([1410, 20290])
    along = (end - start) / (end[1] - start[1])
    # The curve leaves King tangent to the straight, and reaches Townsend
    # tangent to the Embarcadero, before the next cross-street at Brannan.
    townsend = np.array([1852, 20957])
    brannan = np.array([3180, 22036])
    exit = (brannan - townsend) / (brannan[0] - townsend[0])
    t = np.linspace(0, 1, 64)[:, None]
    curve = (
        (1 - t) ** 3 * end
        + 3 * (1 - t) ** 2 * t * (end + 302 * along)
        + 3 * (1 - t) * t**2 * (townsend - 286 * exit)
        + t**3 * townsend
    )
    return np.vstack([start, curve, brannan + 130 * exit])


def streets(records, projection):
    """Keep the cross streets continuous across the parallel lanes."""
    axis = LineString(projection.metres(median()))
    sides = {
        key: projection.xy(axis.offset_curve(offset).coords)
        for key, offset in [("T", HALF_SPACING), ("F", -HALF_SPACING)]
    }
    for name, width, direction, path in records:
        if name not in ("KING", "02ND", "BERRY", "THE EMBARCADERO"):
            yield name, width, direction, path
            continue
        xy = projection.xy(path)
        x, y = xy[0]
        if name == "KING" and 17500 < y < 21000:
            continue
        if name == "BERRY" and 800 < x < 900 and 20400 < y < 20450:
            # The isolated stub in the city network is inside the paved
            # marina parking area, not a six-lane street through the park.
            continue
        if name == "02ND" and 1380 < xy[-1, 0] < 1440 and 19900 < xy[-1, 1] < 20000:
            xy[-1, 0] = 1329
            path = projection.metres(xy)
        if name == "THE EMBARCADERO" and 1810 < x < 1900 and 20900 < y < 21000:
            continue
        if name == "THE EMBARCADERO" and 3150 < x < 3200 and 22000 < y < 22100:
            # Join the corresponding side on the far side of Brannan.
            side = sides[direction]
            pts = projection.metres(np.vstack([side, xy[2:]]))
            yield "KING DIVIDED", HALF_WIDTH, direction, pts
            continue
        yield name, width, direction, path


def in_median(x, y):
    points = median()
    if np.isscalar(y) and not 16600 < y < points[-1, 1]:
        return False
    center = np.interp(y, points[:, 1], points[:, 0])
    return (
        (16600 < y)
        & (y < points[-1, 1])
        & (abs(x - center) < np.where(y < 20220, 44, 66))
    )
