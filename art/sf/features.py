"""Draw smaller features missing from the larger municipal surveys."""

import cv2 as cv
import numpy as np


def features(index, building_mask):
    import osmium
    from blocks_data import HEIGHT, WIDTH, points
    from geometry import INPUT

    ways = osmium.FileProcessor(
        INPUT / "complete.pbf", osmium.osm.NODE | osmium.osm.WAY
    ).with_locations()
    for way in ways.with_filter(osmium.filter.EntityFilter(osmium.osm.WAY)):
        tags = way.tags
        first = way.nodes[0].location
        if not first.valid() or not (
            -122.53 < first.lon < -122.335 and 37.695 < first.lat < 37.845
        ):
            continue
        k = None
        if (
            tags.get("railway") in ("tram", "light_rail", "narrow_gauge", "cable_car")
            and "tunnel" not in tags
            and not tags.get("layer", "").startswith("-")
        ):
            k = "track"
        elif (
            tags.get("railway") == "platform"
            and "tunnel" not in tags
            and tags.get("subway") != "yes"
            and not tags.get("layer", "").startswith("-")
        ):
            k = "platform"
        elif way.id == 28689469 and tags.get("landuse") == "railway" and way.is_closed():
            # Fourth & King terminal, storage tracks and the lead past Seventh.
            k = "caltrain_yard"
        elif tags.get("man_made") == "pier":
            k = "pier"
        elif way.is_closed() and tags.get("natural") in (
            "beach",
            "sand",
            "wood",
            "scrub",
        ):
            k = tags["natural"]
        elif (
            way.is_closed()
            and "building" in tags
            and tags.get("building")
            not in ("no", "roof", "construction", "ruins", "bridge", "underground")
        ):
            k = "infill"
        if not k or any(not n.location.valid() for n in way.nodes):
            continue
        p = points([(n.lon, n.lat) for n in way.nodes])
        if k == "infill":
            x, y, w, h = cv.boundingRect(p)
            if (
                min(w, h) < 18
                or cv.contourArea(p) < 730
                or x < 0
                or y < 0
                or x + w >= WIDTH
                or y + h >= HEIGHT
            ):
                continue
            m = building_mask[y // 8 : (y + h) // 8 + 1, x // 8 : (x + w) // 8 + 1]
            test = np.zeros_like(m)
            cv.fillPoly(test, [p // 8 - [x // 8, y // 8]], 1)
            if (test & m).sum() > 0.16 * test.sum():
                continue
            try:
                z = float(
                    tags.get("height") or 3.25 * float(tags.get("building:levels", "2"))
                )
            except ValueError:
                z = 7
            z = float(np.clip(z, 3, 310))
            index.add(
                "building",
                p,
                z,
                int(way.id),
                [],
                rise=round(z * 4),
                shadow=round(z * 1.7),
            )
        else:
            index.add(k, p)


def corrected_heights(packed, aerial=None):
    """Use local low-rise heights where tree crowns dominate a narrow footprint.

    The survey median is a first-return height. On a thin structure under
    mature trees it can describe foliage rather than the roof. Require
    evidence from the registered near-infrared survey too. Preserve genuine
    towers, larger roofs and groups of towers.
    """
    from scipy.spatial import cKDTree

    if aerial is None:
        from geometry import INPUT

        aerial = np.load(INPUT / "aerial.npy", mmap_mode="r")
    raw = packed["levels"]
    result = raw.copy()
    points, ends = packed["points"], packed["ends"]
    starts = np.r_[0, ends[:-1]]
    centers = (
        np.add.reduceat(points.astype(float), starts, axis=0) / (ends - starts)[:, None]
    )
    tree = cKDTree(centers)
    for i in np.flatnonzero(raw >= 24):
        # One projection unit is roughly 12 metres. Look across a few blocks.
        p = points[starts[i] : ends[i]]
        if min(cv.minAreaRect(p)[1]) > 0.5:
            continue
        near = [j for j in tree.query_ball_point(centers[i], 17) if j != i]
        if near and raw[near].max() >= 0.55 * raw[i]:
            continue
        poly = np.rint(p * 8).astype("int32")
        x, y, w, h = cv.boundingRect(poly)
        x, y, w, h = x - 5, y - 5, w + 10, h + 10
        if x < 0 or y < 0 or y + h > aerial.shape[0] or x + w > aerial.shape[1]:
            continue
        footprint = np.zeros((h, w), "uint8")
        cv.fillPoly(footprint, [poly - np.int32([x, y])], 1)
        red, _, _, nir = cv.split(aerial[y : y + h, x : x + w].astype("f"))
        canopy = (nir - red) > 0.125 * (nir + red + 16)
        around = cv.dilate(footprint, np.ones((9, 9), "uint8"))
        if canopy[footprint > 0].mean() >= 0.20 and canopy[around > 0].mean() > 0.55:
            result[i] = np.median(raw[near]) if near else 7
    return result
