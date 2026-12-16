"""Covered San Francisco reservoir roofs and the Sunset solar array."""

import cv2 as cv
import numpy as np
from geometry import INPUT

SUNSET_NORTH = 26278098


def index_reservoirs(index):
    import osmium
    from blocks_data import points

    ways = osmium.FileProcessor(
        INPUT / "complete.pbf", osmium.osm.NODE | osmium.osm.WAY
    ).with_locations()
    for way in ways.with_filter(osmium.filter.EntityFilter(osmium.osm.WAY)):
        if way.tags.get("man_made") != "reservoir_covered" or not way.is_closed():
            continue
        if any(not n.location.valid() for n in way.nodes):
            continue
        p = points([(n.lon, n.lat) for n in way.nodes])
        index.add("reservoir", p, int(way.id), margin=36)


AA = cv.LINE_AA
INK = (75, 84, 91)
RIM = (247, 238, 210)


def draw_reservoirs(block):
    for p, key in block.records("reservoir"):
        _draw_roof(block, p, key)


def _draw_roof(block, p, key):
    # OSM outlines follow the retaining walls. Keep above-ground tanks
    # free of generic planting even where mapped as a public park.
    cv.fillPoly(block.reserved, [p], 255)
    cv.fillPoly(block.lawn, [p], 0)
    shed = key == SUNSET_NORTH
    img = block.image
    ring = p[:-1]
    edges = np.roll(ring, -1, axis=0) - ring
    lengths = np.linalg.norm(edges, axis=1)
    k = np.argmax(lengths)
    if lengths[k] < 2:
        return
    u = edges[k] / lengths[k]
    if u[0] < 0:
        u = -u
    v = np.array([-u[1], u[0]])
    axes = np.column_stack((u, v))
    uv = ring @ axes
    low = uv.min(0)
    span = uv.max(0) - low
    origin = axes @ low
    # The long expansion joints have different pitches on the two
    # Sunset basins. Work in reservoir space, including on tile edges.
    cols, rows = np.maximum(
        1, np.rint(span / [385 if shed else 330, 260 if shed else 215]).astype(int)
    )
    pitch = span / [cols, rows]

    def at(x, y):
        return np.rint(origin + x * u + y * v).astype("i")

    def stroke(path, c, width=1):
        cv.polylines(layer, [np.int32(path)], False, c, width, AA)

    def pad(x, y, w, h, c):
        cv.fillPoly(
            layer,
            [np.int32([at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h)])],
            c,
            AA,
        )

    for offset, width, c in [
        (9, 18, (141, 139, 128)),
        (0, 17, INK),
        (0, 13, RIM),
        (0, 7, (169, 164, 148)),
    ]:
        cv.polylines(
            img,
            [p if offset == 0 else np.int32(p + [8, offset])],
            True,
            c,
            width,
            AA,
        )
    roof = (202, 202, 193) if key in (28575415, 430135583) else (167, 167, 158)
    layer = np.full_like(img, roof)
    for i in range(cols):
        for j in range(rows):
            x, y = i * pitch[0], j * pitch[1]
            w, h = pitch
            if shed:
                # In the 2022 NAIP survey the western bank is darker
                # than the eastern one. Preserve its cooler blue cast.
                panel = (113, 137, 158) if i < cols * 0.5 else (155, 176, 189)
                pad(x + 5, y + 5, w - 10, h - 10, (78, 97, 116))
                for r in np.arange(y + 6, y + h - 17, 17):
                    pad(x + 6, r, w - 12, 14, panel)
                    stroke([at(x + 6, r), at(x + w - 6, r)], (212, 224, 223))
                for t in np.arange(x + 6, x + w - 6, 12):
                    stroke([at(t, y + 5), at(t, y + h - 5)], (179, 197, 205))
                for t in np.arange(x + 7, x + w - 6, 60):
                    stroke([at(t, y + 5), at(t, y + h - 5)], (68, 83, 99), 2)
            else:
                for t in np.arange(31, w, 31):
                    stroke([at(x + t, y), at(x + t, y + h)], (149, 152, 147))
                for t in np.arange(31, h, 31):
                    stroke([at(x, y + t), at(x + w, y + t)], (156, 157, 151))
            stroke([at(x + w, y), at(x, y), at(x, y + h)], (129, 135, 131), 5)
            stroke([at(x + w, y), at(x, y), at(x, y + h)], (216, 208, 191), 3)
            if (i + 2 * j) % 3 == 1:
                pad(x + 12, y + 14, 24, 18, INK)
                pad(x + 10, y + 10, 24, 18, RIM)
                for t in range(14, 32, 4):
                    stroke([at(x + t, y + 12), at(x + t, y + 26)], (129, 144, 148), 2)

    mask = np.zeros(img.shape[:2], np.uint8)
    cv.fillPoly(mask, [p], 255)
    cv.copyTo(layer, mask, img)
    for width, c in [(8, INK), (5, RIM), (2, (164, 170, 166))]:
        cv.polylines(img, [p], True, c, width, AA)
