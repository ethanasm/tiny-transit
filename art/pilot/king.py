"""Draw the divided street along Oracle Park and the Embarcadero in the common map projection."""

import json
import math
from functools import lru_cache
from pathlib import Path

import numpy as np
from scipy.interpolate import CubicSpline
from shapely import LineString, box, union_all
from shapely.affinity import translate

from lidar import LAT, LON, A, B

# Between Fifth and Second, DataSF connects both carriageways to one routing
# node per crossing. Drawing those connectors literally makes an X at every
# intersection. Follow the median instead, with one tangent into the bend.
HALF_SPACING = 13
HALF_WIDTH = 5.6


@lru_cache(maxsize=1)
def median():
    """Use the same paired N alignment as the vehicles, from King to the portal."""
    path = Path(__file__).resolve().parents[2] / "shared/data/static.json"
    shape = next(
        s
        for s in json.loads(path.read_bytes())["shapes"]
        if s["id"] == "muni:N:outbound:0" and s["level"] == "street"
    )
    lat, lon = np.array(shape["points"]).T
    en = np.column_stack(
        ((lon - LON) * 111320 * math.cos(math.radians(LAT)), (lat - LAT) * 110540)
    )
    points = en @ A.T + B
    # Clip the approach beyond the artwork, interpolating on the King straight.
    i = int(np.argmax(points[:, 1] >= 16378))
    if not i or np.linalg.norm(points[-1] - [7724, 23755]) > 40:
        raise ValueError("Check the N alignment from King to the Folsom portal")
    a, b = points[i - 1 : i + 1]
    start = a + (b - a) * (16378 - a[1]) / (b[1] - a[1])
    return np.vstack([start, points[i:]])


@lru_cache(maxsize=1)
def corridor():
    # Continue on the tangent at the portal, then follow the surface street
    # past the Ferry Building where the subway turns away from the road.
    first = median()
    x, y = np.array(
        [
            first[-1],
            (7950, 23790),
            (8650, 23840),
            (9203, 23863),
            (9714, 23858),
            (10400, 23858),
            (11000, 23980),
            (11703, 24062),
            (13787, 24312),
            (15138, 24478),
        ]
    ).T
    dx, dy = first[-1] - first[-2]
    path = CubicSpline(x, y, bc_type=((1, dy / dx), "natural"))
    samples = np.linspace(x[0], x[-1], 250)
    return np.vstack([first[:-1], np.column_stack((samples, path(samples)))])


def carriageways():
    """The paved lanes on both sides of the median, in metres like streets()."""
    axis = LineString((corridor() - B) @ np.linalg.inv(A.T))
    return union_all(
        [axis.offset_curve(side * HALF_SPACING).buffer(HALF_WIDTH) for side in (-1, 1)]
    )


@lru_cache(maxsize=1)
def roadbed():
    """Ground that is street in life: the drawn lanes, their median and kerbs,
    and the wider real roadway in front of the Ferry Building."""
    axis = LineString(corridor())
    ferry = axis.intersection(box(9300, 23000, 11300, 25000))
    # The real crossing to the Ferry Building, between the two brick plazas.
    crossing = LineString([(10423, 23560), (10423, 23850)])
    return union_all(
        [axis.buffer(126), translate(ferry, 0, 90).buffer(110), crossing.buffer(75)]
    )


def streets(records, projection):
    """Keep the cross streets continuous across the parallel lanes."""
    axis = LineString(projection.metres(corridor()))
    for direction, offset in [("T", HALF_SPACING), ("F", -HALF_SPACING)]:
        side = axis.offset_curve(offset)
        yield "KING DIVIDED", HALF_WIDTH, direction, np.asarray(side.coords)
    for name, width, direction, path in records:
        if name == "THE EMBARCADERO":
            continue
        if name not in ("KING", "02ND", "BERRY"):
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
        yield name, width, direction, path


def in_median(x, y):
    points = median()
    if np.isscalar(y) and not 16600 < y < points[-1, 1] + 90:
        return False
    # Use the monotone coordinate on each side of the King Street bend.
    # The first wide east-west straight passes the ballpark at Townsend.
    i = np.searchsorted(points[:, 0], 1700)
    u, v = points[i]
    king_x = np.interp(y, points[: i + 1, 1], points[: i + 1, 0])
    shore_y = np.interp(x, points[i - 1 :, 0], points[i - 1 :, 1])
    return (
        (16600 < y) & (y <= v) & (abs(x - king_x) < np.where(y < 20220, 44, 66))
    ) | ((x >= u - 65) & (x <= points[-1, 0] + 40) & (abs(y - shore_y) < 54))
