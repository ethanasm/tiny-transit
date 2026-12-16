"""Protect roads from roof extraction, including elevated freeway decks."""

import json
from functools import lru_cache

import cv2
import numpy as np
from shapely import LineString
from shapely.geometry import shape

import central
from city import ASPHALT, Crop, Projection, Road
from city_data import OUTPUT, AppGrid, coordinates, parts, rows
from freeways import draw as draw_i80
from lidar import MAP, TMP

DATA = TMP / "decks.json"


def acquire():
    grid = AppGrid(MAP)
    result = []
    for record in rows(
        "3psu-pn9h", "street,oneway,line", "active=true and layer='FREEWAYS'"
    ):
        name = record["street"]
        for line in parts(
            grid.project(shape(record["line"])).intersection(grid.bounds), "LineString"
        ):
            if line.length < 1:
                continue
            result.append(
                [
                    name,
                    8.8 if "BOUND" in name else 4.5,
                    record["oneway"],
                    coordinates(line),
                ]
            )
    DATA.write_text(json.dumps(result, separators=(",", ":")))
    print(len(result), "freeway segments")


def remove_roads(elevated, start, step):
    """Classify deck returns as transportation structures before labelling roofs."""
    for path, key in [(OUTPUT, "streets"), (DATA, None)]:
        roads = json.loads(path.read_bytes())
        for _, width, _, points in roads[key] if key else roads:
            padding = max(1, width * 0.78) if key else width + 2.5
            outline = LineString(points).buffer(padding, quad_segs=5)
            if outline.is_empty:
                continue
            pixels = np.rint(
                (np.asarray(outline.exterior.coords) - start) / step - 0.5
            ).astype("int32")
            cv2.fillPoly(elevated, [pixels], 0)


@lru_cache(maxsize=1)
def freeways():
    return [Road(*r) for r in json.loads(DATA.read_bytes())]


def draw_decks(x, y, image, water, scale):
    """Draw decks on the common ground plane used by street-level vehicles."""
    h, w = water.shape
    crop = Crop(Projection(MAP), x, y, w // scale, h // scale, scale)
    bounds = crop.bounds(18)
    draw_i80(x, y, image, water, scale)
    central.ramps(x, y, image, scale)
    nearby = [
        r
        for r in freeways()
        if not r.name.startswith("I-80")
        and r.line.intersects(bounds)
        # The visible US-101 segments in the Market corridor are drawn as
        # an elevated, continuous roadway by central.landmark.
        and not (
            r.name.startswith("HWY 101")
            and crop.projection.xy(r.points)[:, 0].max() > 7800
        )
    ]
    if not nearby:
        return
    # Crop normally includes a padding frame. Here image and water are already trimmed.
    crop.padding = 0
    # One outline for contiguous runs, avoiding round caps on internal joins.
    # Draw ramps first, then the through lanes on top of them.
    from shapely import affinity, union_all

    for wide in (False, True):
        roads = [r for r in nearby if (r.width > 5) == wide]
        if not roads:
            continue
        area = union_all([r.area for r in roads])
        shadow = np.zeros_like(water)
        crop.polygon(shadow, affinity.translate(area, -2, 1), 1)
        image[shadow > 0] = image[shadow > 0] * [0.75, 0.8, 0.86]
        for extra, color in [
            (1.1, (79, 84, 93)),
            (0.86, (208, 204, 193)),
            (0.22, (104, 111, 120)),
            (0, ASPHALT),
        ]:
            poly = area.buffer(extra) if extra else area
            crop.polygon(image, poly, color)
            if extra == 1.1:
                crop.polygon(water, poly, 0)
        for r in roads:
            r.lane_stripes(crop, image, 0, r.length)


if __name__ == "__main__":
    acquire()
