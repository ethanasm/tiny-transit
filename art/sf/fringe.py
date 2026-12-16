"""Continue street and land coverage where the city surveys end."""

import cv2 as cv
import numpy as np

# 448 × 160 projected units at z6, including the bridge and tidal rocks.
MARIN_CELLS = frozenset((x, y) for x in range(28) for y in range(10))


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
    if block.marin:
        # Dry coastal prairie, ochre sandstone and sheltered scrub. Preserve
        # roads and courtyards by limiting this pass to the unpainted ground.
        for threshold, color in (
            (255, (225, 210, 172)),
            (160, (220, 198, 147)),
            (145, (211, 188, 135)),
            (133, (198, 182, 128)),
            (115, (176, 166, 119)),
            (99, (155, 151, 110)),
            (83, (135, 138, 106)),
        ):
            block.image[(base < threshold) & use] = color
        return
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


def headlands(lines):
    """Join the Marin shoreline from the Pacific across to Richardson Bay."""
    from shapely import MultiLineString, Polygon, box, line_merge, make_valid

    frame = box(-122.527, 37.817, -122.46, 37.844)
    coast = line_merge(MultiLineString(lines).intersection(frame))
    parts = getattr(coast, "geoms", [coast])
    land = []
    for line in parts:
        if line.is_ring:
            land.append(Polygon(line))
        elif (
            line.coords[0][0] == frame.bounds[0]
            and line.coords[-1][1] == frame.bounds[3]
        ):
            # OSM orients the coast with land to the left. Close beyond the
            # image, where the northern and western edges meet.
            land.append(Polygon([*line.coords, (frame.bounds[0], frame.bounds[3])]))
    if not any(p.contains(box(-122.515, 37.837, -122.51, 37.838)) for p in land):
        raise ValueError("Incomplete Marin Headlands coastline")
    return [make_valid(p) for p in land]


def marin(index):
    import osmium
    from blocks_data import points
    from geometry import INPUT

    data = osmium.FileProcessor(INPUT / "complete.pbf").with_locations()
    lines = []
    for way in data.with_filter(osmium.filter.EntityFilter(osmium.osm.WAY)):
        kind = way.tags.get("natural")
        if kind not in ("coastline", "reef", "bare_rock", "cliff"):
            continue
        coords = [(n.lon, n.lat) for n in way.nodes if n.location.valid()]
        if len(coords) < 2 or not any(
            x < -122.46 and 37.817 < y < 37.844 for x, y in coords
        ):
            continue
        if kind == "coastline":
            lines.append(coords)
        elif kind == "cliff" or way.is_closed():
            index.add(kind, points(coords))
    return headlands(lines)


def bluffs(block):
    """Breakers along the exposed shore, tidal reefs and surveyed rock faces."""
    image = block.image
    aa = cv.LINE_AA
    if block.water.any():
        # Distance on the padded block keeps every band continuous at seams.
        depth = cv.distanceTransform(block.water, cv.DIST_L2, 5)
        sea = depth > 0
        for width, color in (
            (57, (147, 198, 199)),
            (34, (159, 208, 206)),
            (16, (183, 221, 214)),
            (6, (236, 242, 225)),
        ):
            image[sea & (depth < width)] = color
    for (p,) in block.records("reef"):
        cv.fillPoly(image, [p], (107, 167, 173), aa)
        cv.polylines(image, [p], True, (191, 222, 216), 3, aa)
    for (p,) in block.records("bare_rock"):
        cv.fillPoly(image, [p], (167, 153, 130), aa)
        cv.polylines(image, [p], True, (112, 111, 92), 4, aa)
        cv.polylines(image, [p], True, (220, 204, 166), 2, aa)
    for (p,) in block.records("cliff"):
        cv.polylines(image, [p + np.int32([0, 5])], False, (135, 117, 88), 8, aa)
        cv.polylines(image, [p], False, (225, 201, 160), 5, aa)
