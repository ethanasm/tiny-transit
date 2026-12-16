"""Fine paths, service drives and playing surfaces for the All SF atlas."""

import cv2 as cv
import numpy as np

AA = cv.LINE_AA
LINE = (250, 247, 214)
TURF = (115, 174, 96)
CLAY = (186, 101, 75)


def path_style(t):
    """DataSF already supplies the road network and intersection markings."""
    if (
        t.get("area") == "yes"
        or t.get("indoor") == "yes"
        or t.get("tunnel")
        or t.get("covered") == "yes"
    ):
        return None
    road = t.get("highway")
    if road == "service":
        return "drive", {"parking_aisle": 24, "driveway": 17, "alley": 22}.get(
            t.get("service"), 28
        )
    if road == "footway" and t.get("footway") in (
        "sidewalk",
        "crossing",
        "traffic_island",
    ):
        return None
    width = {
        "footway": 11,
        "path": 9,
        "pedestrian": 19,
        "steps": 12,
        "cycleway": 15,
        "bridleway": 12,
        "track": 17,
    }.get(road)
    if not width:
        return None
    if road == "steps":
        return "steps", width
    trail = road in ("path", "bridleway", "track") or t.get("surface") in (
        "dirt",
        "gravel",
        "ground",
        "unpaved",
    )
    return ("trail" if trail else "walk"), width


def index_recreation(index):
    import osmium
    from blocks_data import points
    from geometry import INPUT

    def projected(nodes):
        try:
            xy = [(n.lon, n.lat) for n in nodes]
        except osmium.InvalidLocationError:
            return None
        if len(xy) < 2 or not any(
            -122.526 < x < -122.34 and 37.699 < y < 37.84 for x, y in xy
        ):
            return None
        return points(xy)

    # Include multipolygons. In particular Cox Stadium's running track is a
    # relation with a grass infield, while the polo field's circuit is two ways.
    data = osmium.FileProcessor(str(INPUT / "complete.pbf")).with_areas()
    for f in data.with_filter(
        osmium.filter.EntityFilter(osmium.osm.WAY | osmium.osm.AREA)
    ):
        t = f.tags
        leisure = t.get("leisure")
        if f.is_way():
            style = path_style(t) if "highway" in t else None
            if leisure == "track" and t.get("area") == "no":
                style = ("circuit", 36)
            if style:
                p = projected(f.nodes)
                if p is not None:
                    index.add("rec_path", p, *style, margin=40)
            continue
        if leisure not in ("pitch", "track", "stadium", "playground", "swimming_pool"):
            continue
        if "building" in t or t.get("indoor") == "yes" or t.get("area") == "no":
            continue
        sport = (t.get("sport") or "").split(";")[0]
        if leisure == "stadium" and t.get("name") not in (
            "Golden Gate Park Polo Field and Stadium",
            "Cox Stadium",
        ):
            continue
        lanes = int(t.get("lanes", "6")) if t.get("lanes", "6").isdigit() else 6
        for outer in f.outer_rings():
            p = projected(outer)
            if p is None or len(p) < 4:
                continue
            holes = [
                h.tolist()
                for ring in f.inner_rings(outer)
                if (h := projected(ring)) is not None
            ]
            index.add(
                "rec_ground",
                p,
                leisure,
                sport,
                holes,
                max(1, min(10, lanes)),
                margin=36,
            )


def field_markings(img, p, sport):
    """Use the four actual surveyed corners when available. On sloping
    terrain the projected pitch can be a trapezoid instead of a rectangle."""
    rect = cv.minAreaRect(p)
    long, short = sorted(rect[1], reverse=True)
    if short < 12 or cv.contourArea(p) < long * short * 0.78:
        return
    quad = cv.approxPolyDP(p, 0.012 * long, True).reshape(-1, 2)
    if len(quad) != 4:
        quad = cv.boxPoints(rect)
    a, b, c, d = quad.astype(float)
    if np.linalg.norm(a - b) < np.linalg.norm(b - c):
        a, b, c, d = b, c, d, a

    def point(x, y):
        xy = ((1 - x) * a + x * b) * (1 - y) + ((1 - x) * d + x * c) * y
        return np.floor(xy + 0.500001).astype("int32")

    def line(x, y, x1, y1, color=LINE, w=1):
        cv.line(img, point(x, y), point(x1, y1), color, w, AA)

    def box(x, y, x1, y1, fill=None):
        corners = np.array([point(x, y), point(x1, y), point(x1, y1), point(x, y1)])
        if fill is not None:
            cv.fillConvexPoly(img, corners, fill, AA)
        else:
            cv.polylines(img, [corners], True, LINE, 1, AA)

    if sport in ("tennis", "pickleball"):
        box(0.06, 0.06, 0.94, 0.94, (79, 146, 165))
        box(0.06, 0.06, 0.94, 0.94)
        box(0.06, 0.16, 0.94, 0.84)
        box(0.26, 0.16, 0.74, 0.84)
        line(0.26, 0.5, 0.74, 0.5)
        line(0.5, 0.02, 0.5, 0.98, (51, 79, 87), 2)
        line(0.5, 0.02, 0.5, 0.98)
    elif sport in ("soccer", "american_football"):
        for i in range(0, 10, 2):
            box(i / 10, 0, (i + 1) / 10, 1, (125, 181, 101))
        box(0.025, 0.035, 0.975, 0.965)
        line(0.5, 0.035, 0.5, 0.965)
        if sport == "american_football":
            for x in np.linspace(0.1, 0.9, 11):
                line(x, 0.035, x, 0.965)
        else:
            cv.circle(img, point(0.5, 0.5), round(0.135 * short), LINE, 2, AA)
            for x, dx in ((0.025, 1), (0.975, -1)):
                box(x, 0.2, x + dx * 0.15, 0.8)
                box(x, 0.375, x + dx * 0.05, 0.625)
                cv.circle(img, point(x + dx * 0.10, 0.5), 2, LINE, -1, AA)
                line(x, 0.44, x, 0.56, LINE, 4)
    elif sport == "basketball":
        box(0.04, 0.045, 0.96, 0.955)
        line(0.5, 0.045, 0.5, 0.955)
        cv.circle(img, point(0.5, 0.5), round(0.115 * short), LINE, 1, AA)
        for x, dx in ((0.04, 1), (0.96, -1)):
            box(x, 0.34, x + dx * 0.19, 0.66, (179, 106, 77))
            box(x, 0.34, x + dx * 0.19, 0.66)
            cv.circle(img, point(x + dx * 0.19, 0.5), round(0.12 * short), LINE, 1, AA)
            line(x + dx * 0.03, 0.43, x + dx * 0.03, 0.57, LINE, 2)
    elif sport == "four_square":
        line(0.5, 0, 0.5, 1)
        line(0, 0.5, 1, 0.5)
    elif sport == "swimming":
        for i in range(1, 6):
            line(0.04, i / 6, 0.96, i / 6, (216, 244, 238))


def track_lanes(img, rings, lanes):
    """Follow the inner oval. Sprint starts can extend the outer edge into
    a spur, which must not introduce a hairpin turn into every lane."""
    outer, inner = rings[:2]
    if not cv.contourArea(inner):
        return
    q = inner[:-1].astype(float)
    tangent = np.roll(q, -1, axis=0) - q
    tangent /= np.maximum(1, np.linalg.norm(tangent, axis=1, keepdims=True))
    tangent += np.roll(tangent, 1, axis=0)
    normals = tangent[:, ::-1] * (1, -1) * np.sign(cv.contourArea(inner, oriented=True))
    normals /= np.maximum(0.001, np.linalg.norm(normals, axis=1, keepdims=True))
    width = np.array([max(0, cv.pointPolygonTest(outer, tuple(pt), True)) for pt in q])
    median = np.median(width)
    count = min(lanes, int(median // 4))
    width = np.minimum(width, median * 1.08)
    for i in range(1, count):
        path = q + normals * width[:, None] * i / count
        # Round the sampled bends, keeping the long straightaways straight.
        for _ in range(2):
            ends = np.roll(path, -1, axis=0)
            path = np.stack(
                (0.75 * path + 0.25 * ends, 0.25 * path + 0.75 * ends), axis=1
            ).reshape(-1, 2)
        cv.polylines(img, [np.rint(path).astype("int32")], True, (241, 207, 170), 1, AA)


def ground(block, p, kind, sport, holes, lanes):
    rings = [p] + [np.int32(h) - block.origin for h in holes]
    # Clear the complete infield too. Narrow tree crowns should not hang
    # over the edge of a court or out onto a lane.
    for mask, value in [(block.lawn, 0), (block.reserved, 255)]:
        cv.fillPoly(mask, [p], value)
        cv.polylines(mask, [p], True, value, 20)
    color = TURF
    if kind == "track":
        color = CLAY if sport == "running" else (187, 155, 114)
    elif kind == "playground":
        color = (224, 177, 114)
    elif kind == "swimming_pool":
        color, sport = (91, 187, 207), "swimming"
    elif kind == "pitch":
        color = {
            "tennis": (77, 154, 123),
            "pickleball": (77, 154, 123),
            "basketball": (204, 147, 102),
            "four_square": (172, 145, 130),
            "multi": (174, 153, 134),
            "beachvolleyball": (233, 214, 163),
        }.get(sport, TURF)
    if kind == "track" and holes:
        cv.fillPoly(block.image, [p], TURF, AA)
    cv.fillPoly(block.image, rings, color, AA)
    if kind == "track" and sport == "running" and holes:
        track_lanes(block.image, rings, lanes)
    if kind in ("pitch", "swimming_pool"):
        field_markings(block.image, p, sport)
    cv.polylines(
        block.image, rings, True, LINE if kind != "stadium" else (90, 130, 77), 2, AA
    )


def draw_recreation(block):
    colors = {
        "drive": ((113, 115, 115), (148, 150, 152)),
        "walk": ((170, 154, 125), (245, 228, 191)),
        "trail": ((155, 137, 96), (217, 189, 135)),
        "steps": ((125, 124, 112), (216, 209, 183)),
        "circuit": ((104, 117, 104), (130, 132, 132)),
    }
    paths = list(block.records("rec_path"))
    for p, style, width in paths:
        cv.polylines(block.image, [p], False, colors[style][0], width + 3, AA)
        cv.polylines(block.reserved, [p], False, 255, width + 12)
        cv.polylines(block.lawn, [p], False, 0, width + 12)
    for p, style, width in paths:
        cv.polylines(block.image, [p], False, colors[style][1], width, AA)
    order = {"stadium": 0, "track": 1, "playground": 2, "pitch": 3, "swimming_pool": 4}
    for record in sorted(
        block.records("rec_ground"), key=lambda r: (order[r[1]], -cv.contourArea(r[0]))
    ):
        ground(block, *record)
    # The cycling circuit runs inside the historic polo field's sand oval.
    circuits = [p for p, style, _ in paths if style == "circuit"]
    if circuits:
        cv.polylines(block.image, circuits, False, LINE, 40, AA)
        cv.polylines(block.image, circuits, False, colors["circuit"][1], 36, AA)
        cv.polylines(block.image, circuits, False, LINE, 1, AA)
