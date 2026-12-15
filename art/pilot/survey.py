"""Convert lidar to stepped solids and municipal records to ground features in metres."""

import json
import math
from collections import defaultdict

import cv2
import laspy
import numpy as np
from scipy import ndimage as ndi
from scipy.signal import find_peaks
from shapely.geometry import LineString, Point, Polygon

from fetch import CACHE, CENTERS, DEPTH, HERE, cloud, nodes, origin

STEP = 0.5
EDGE = 192
N = 936


def heights(name):
    x, y, k = origin(name)
    layers = []
    # Use the same sampling for all levels of the EPT octree. No RGB attributes.
    for key in sorted(nodes(name, DEPTH)):
        las = laspy.read(cloud(key), laz_backend=laspy.LazBackend.Lazrs)
        a = np.stack(
            (
                (np.asarray(las.x) - x) * k,
                (np.asarray(las.y) - y) * k,
                np.asarray(las.z),
                np.asarray(las.classification),
            ),
            1,
        )
        layers.append(
            a[
                (a[:, 0] >= -EDGE)
                & (a[:, 1] >= -EDGE)
                & (a[:, 0] < N * STEP - EDGE)
                & (a[:, 1] < N * STEP - EDGE)
                & (a[:, 2] > -5)
                & (a[:, 2] < 340)
                & np.isin(a[:, 3], [1, 2, 6])
            ].astype("f")
        )
    a = np.concatenate(layers)
    count = len(a)
    print(name, count, "points", np.unique(a[:, 3], return_counts=True), flush=True)

    def surface(points):
        grid = np.full((N, N), -999, "f")
        i, j = ((points[:, :2] + EDGE) / STEP).astype(int).T
        np.maximum.at(grid, (j, i), points[:, 2])
        return grid[
            tuple(
                ndi.distance_transform_edt(
                    grid == -999, return_distances=False, return_indices=True
                )
            )
        ]

    ground = ndi.gaussian_filter(surface(a[a[:, 3] == 2]), 10)
    z = cv2.medianBlur(surface(a) - ground, 5)
    return z


def rings(binary):
    contours, hier = cv2.findContours(
        binary.astype("uint8"), cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE
    )
    if hier is None:
        return
    for i, c in enumerate(contours):
        if hier[0, i, 3] != -1 or cv2.contourArea(c) < 55:
            continue

        def simplify(path):
            p = cv2.approxPolyDP(path, 2.1, True)[:, 0, :]
            return p * STEP - EDGE + STEP / 2

        holes = [
            simplify(child)
            for j, child in enumerate(contours)
            if hier[0, j, 3] == i and cv2.contourArea(child) > 80
        ]
        shell = simplify(c)
        if len(shell) < 3:
            continue
        poly = Polygon(shell, [h for h in holes if len(h) >= 3]).buffer(0)
        if poly.geom_type == "Polygon" and poly.area > 15:
            yield poly


def solids(z):
    # Connected low-level footprints define candidates. Inside each, dominant
    # height modes split the roof, keeping the mass under each setback solid.
    labels, _ = ndi.label(ndi.binary_opening(z > 6, iterations=4))
    for group, region in enumerate(ndi.find_objects(labels), 1):
        take = labels[region] == group
        if take.sum() < 300:
            continue
        samples = z[region][take]
        hist = np.histogram(samples, np.arange(342))[0]
        modes = find_peaks(
            ndi.gaussian_filter1d(hist.astype(float), 1), distance=5, height=40
        )[0]
        if not len(modes):
            continue
        low = 5
        for mode in modes:
            h = float(np.median(samples[abs(samples - mode - 0.5) < 2.5]))
            threshold = max(low, h - 3)
            cut = np.zeros_like(z, dtype=bool)
            cut[region] = take & (z[region] >= threshold)
            cut = ndi.binary_opening(
                ndi.binary_closing(cut, iterations=3), iterations=2
            )
            for poly in rings(cut):
                # Require a measured flat roof at this elevation. Otherwise
                # a taller neighbour's entire silhouette becomes a false step.
                x0, y0, x1, y1 = poly.bounds
                x = int((x0 + EDGE) / STEP)
                y = int((y0 + EDGE) / STEP)
                local = np.zeros(
                    (int((y1 - y0) / STEP) + 1, int((x1 - x0) / STEP) + 1), "uint8"
                )

                def pixels(r, origin=(x0, y0)):
                    return np.round((np.asarray(r.coords) - origin) / STEP).astype(
                        "int32"
                    )

                cv2.fillPoly(
                    local, [pixels(r) for r in [poly.exterior, *poly.interiors]], 1
                )
                flat = (
                    abs(z[y : y + len(local), x : x + local.shape[1]] - h) < 2.5
                ) & (local > 0)
                if flat.sum() * STEP**2 < max(18, poly.area * 0.045):
                    continue
                yield [
                    group,
                    round(h, 1),
                    [list(r.coords)[:-1] for r in [poly.exterior, *poly.interiors]],
                ]
            low = h + 2


def equipment(z, blocks):
    # Isolated returns a few metres above a terrace become low roof fittings.
    # Their surveyed positions matter. The grille and casing are illustrative.
    roof = np.zeros_like(z)
    for _, h, rings in sorted(blocks, key=lambda r: r[1]):
        paths = [
            np.round((np.asarray(r) + EDGE) / STEP - 0.5).astype("int32") for r in rings
        ]
        cv2.fillPoly(roof, paths, h)
    residual = z - roof
    inside = (ndi.minimum_filter(roof, 7) == ndi.maximum_filter(roof, 7)) & (roof > 5)
    candidates = (residual > 0.85) & (residual < 6) & inside
    shapes = []
    for c in cv2.findContours(
        candidates.astype("uint8"), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
    )[0]:
        if cv2.contourArea(c) < 5:
            continue
        (x, y), (w, h), rot = cv2.minAreaRect(c)
        if max(w, h) > 28 or min(w, h) < 2:
            continue
        base = roof[round(y), round(x)]
        if base <= 5:
            continue
        rr = np.int32(c[:, 0, :])
        rise = float(np.median(residual[rr[:, 1], rr[:, 0]]))
        outline = (cv2.boxPoints(((x, y), (w, h), rot)) + 0.5) * STEP - EDGE
        shapes.append(
            [float(base), round(rise, 2), np.round(outline.astype(float), 2).tolist()]
        )
    return shapes


def street_data(name):
    def rows(key):
        return json.loads((CACHE / name / (key + "-v2.json")).read_bytes())

    lon, lat = CENTERS[name]

    def xy(p):
        return [
            round((float(p[0]) - lon) * 111319.49 * math.cos(math.radians(lat)), 2),
            round((float(p[1]) - lat) * 111319.49, 2),
        ]

    curbs = defaultdict(dict)
    for row in rows("curbs"):
        curbs[row.get("street_cnn")][row["curb_zone_id"]] = [
            xy(p) for p in row["shape"]["coordinates"]
        ]
    streets = []
    for row in rows("streets"):
        if row["layer"] != "STREETS":
            continue
        pts = [xy(p) for p in row["line"]["coordinates"]]
        line = LineString(pts)
        dist = [
            Point(p).distance(line) for seg in curbs[row["cnn"]].values() for p in seg
        ]
        widths = [d for d in dist if 2 < d < 19]
        if line.distance(Point(0, 0)) > 215:
            continue
        # A split centerline can retain the old block's curb ID.
        if not widths:
            parent = str(int(row["cnn"]) // 1000 * 1000)
            widths = [
                Point(p).distance(line)
                for seg in curbs[parent].values()
                for p in seg
                if 0 < line.project(Point(p)) < line.length
                and 2 < Point(p).distance(line) < 19
            ]
        streets.append(
            [
                row["street"],
                round(float(np.median(widths)), 2) if widths else None,
                row.get("oneway"),
                pts,
            ]
        )
    # Keep connected street segments when the curb inventory has a gap.
    measured = [s.copy() for s in streets if s[1] is not None]
    for street in streets:
        analogs = [s[1] for s in measured if s[0] == street[0]]
        if analogs:
            typical = round(float(np.median(analogs)), 2)
            if street[1] is None or street[1] < 0.62 * typical:
                street[1] = typical
    streets = [s for s in streets if s[1] is not None]
    trees = [
        [*xy((r["longitude"], r["latitude"])), float(r.get("mapdbh", 0) or 0)]
        for r in rows("trees")
        if r.get("planttype") == "Tree"
    ]
    crossings = [
        xy(r["shape"]["coordinates"])
        for r in rows("crossings")
        if r.get("continental") == "YES"
    ]
    transit = []
    for r in rows("transit"):
        segment = LineString([xy(p) for p in r["shape"]["coordinates"]])
        if segment.distance(Point(0, 0)) < 165:
            transit.append(
                [
                    r["st_name"],
                    r["status"],
                    r["redlane"],
                    round(segment.distance(Point(0, 0)), 1),
                ]
            )
    return {
        "streets": sorted(streets),
        "trees": sorted(trees),
        "crossings": sorted(crossings),
        "transit": sorted(transit),
    }


if __name__ == "__main__":
    for name in CENTERS:
        data = street_data(name)
        z = heights(name)
        data["solids"] = list(solids(z))
        data["equipment"] = equipment(z, data["solids"])
        print(
            name, len(data["solids"]), "solids", [(s[0], s[1]) for s in data["streets"]]
        )
        (HERE / f"{name}.json").write_text(
            json.dumps(data, separators=(",", ":")) + "\n"
        )
