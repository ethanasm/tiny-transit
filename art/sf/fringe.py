"""Continue street and land coverage where the city surveys end."""

import cv2 as cv
import numpy as np


def index_context(index):
    import osmium
    from blocks_data import points
    from geometry import INPUT

    ways = osmium.FileProcessor(INPUT / "complete.pbf").with_locations()
    classes = {
        "primary": 70,
        "trunk": 75,
        "secondary": 62,
        "tertiary": 54,
        "residential": 46,
        "unclassified": 36,
        "living_street": 28,
    }
    for way in ways.with_filter(osmium.filter.EntityFilter(osmium.osm.WAY)):
        kind = way.tags.get("highway")
        if kind not in classes or "tunnel" in way.tags:
            continue
        loc = way.nodes[0].location
        if not loc.valid() or not (
            -122.53 < loc.lon < -122.335 and 37.69 < loc.lat < 37.845
        ):
            continue
        if 37.70825 < loc.lat < 37.823 or any(
            not n.location.valid() for n in way.nodes
        ):
            continue
        p = points([(n.lon, n.lat) for n in way.nodes])
        index.add(
            "road",
            p,
            classes[kind],
            way.tags.get("oneway") != "yes",
            classes[kind] > 60,
            way.tags.get("name", ""),
            margin=100,
        )


def materials(block, sample):
    """Classify large expanses of dry ground into illustrated surface bands."""
    h = len(block.image)
    _r, g, _b, _n = cv.split(sample)
    # Preserve surveyed forms on large bare sites (e.g. Hunters Point).
    # Smoothed reflectance groups break up industrial yards and embankments.
    shade = cv.GaussianBlur(g, (5, 5), 1.2)
    use = (block.water == 0) & (block.lawn == 0)
    base = cv.resize(shade, (h, h))
    # Ease into the port and headlands palette over several blocks,
    # without a tile-edge change of material.
    x = np.arange(h, dtype="f") + block.x
    y = np.arange(h, dtype="f")[:, None] + block.y
    influence = np.maximum(
        (10800 - y) / 2400, np.minimum((x - 68000) / 2200, (y - 45200) / 2400)
    )
    # The quarry and freight yards just beyond the county line are a
    # mix of pale rock and concrete. Keep that distinction down to the edge.
    southern = np.minimum((x - 57400) / 2600, (y - 62600) / 2200)
    base -= np.clip(southern, 0, 1) * 20
    base += np.clip(1 - np.maximum(influence, southern), 0, 1) * 180
    for bound, color in [
        (165, (220, 206, 180)),
        (149, (202, 195, 178)),
        (133, (183, 182, 170)),
        (115, (160, 166, 158)),
        (93, (139, 151, 132)),
    ]:
        block.image[(base < bound) & use] = color
    # Contour only the strongest transitions between surface classes.
    seams = cv.Canny(np.uint8(np.minimum(base, 188)), 5, 10)
    block.image[(seams > 0) & use] = (171, 168, 152)
