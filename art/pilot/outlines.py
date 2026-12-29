"""Straighten building outlines with the city's surveyed footprints.

The laser survey gives heights but its half-metre contours have ragged edges.
DataSF Building Footprints supply the walls. Each footprint is kept only when
the 2023 laser returns still show a building of about that height, then split
into roof levels along its own axes. Buildings newer than the footprints keep
their survey contour, squared to its main axis.
"""

import json
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from scipy.spatial import cKDTree
from shapely import (
    LineString,
    Point,
    Polygon,
    STRtree,
    affinity,
    contains_xy,
    make_valid,
    union_all,
)
from shapely.geometry import box, shape

import king
from city_data import OUTPUT, AppGrid, rows
from lidar import BOXES, MAP, TMP, A, B
from parcels import polygons
from terrain import SIDE, START, STEP

FOOTPRINTS = TMP / "footprints.json"
ROLL = TMP / "roll.json"
CELL = 0.4
# Hand-drawn landmarks rely on the survey solids beneath them.
KEEP = [
    box(*r)
    for r in [
        (7600, 19700, 9300, 22300),
        (0, 18400, 1500, 21200),
        (9500, 24000, 11200, 25253),
        (11700, 11200, 12800, 12100),
        (8200, 17000, 9100, 18450),
    ]
] + [Polygon([(11640, 17959), (12064, 17535), (12420, 17740), (11994, 18170)])]


def fetch():
    grid = AppGrid(MAP)
    limits = np.array([[x, y] for x in [0, MAP["width"]] for y in [0, MAP["height"]]])
    coords = (limits - B) @ np.linalg.inv(A.T)
    west, south = grid.lonlat(*coords.min(axis=0))
    east, north = grid.lonlat(*coords.max(axis=0))
    where = f"within_box(shape,{north + 0.002},{west - 0.003},{south - 0.002},{east + 0.003})"
    result = []
    for row in rows("ynuv-fyni", "hgt_median_m,shape", where):
        if row.get("shape"):
            for part in polygons(grid.project(shape(row["shape"]))):
                ring = np.round(np.asarray(part.exterior.coords[:-1]), 2).tolist()
                holes = [
                    np.round(np.asarray(r.coords[:-1]), 2).tolist()
                    for r in part.interiors
                    if Polygon(r).area > 12
                ]
                result.append([float(row.get("hgt_median_m") or 0), [ring, *holes]])
    FOOTPRINTS.write_text(json.dumps(sorted(result), separators=(",", ":")))
    print(len(result), "footprints")


_heights = None


def heights():
    global _heights
    if _heights is None:
        _heights = np.load(TMP / "height.npy", mmap_mode="r")
    return _heights


def axis(poly):
    """Angle of the longest total run of parallel or square walls, in degrees."""
    edges = []
    for ring in [poly.exterior, *poly.interiors]:
        d = np.diff(np.asarray(ring.coords), axis=0)
        edges.append(d)
    d = np.vstack(edges)
    length = np.hypot(*d.T)
    angle = np.degrees(np.arctan2(d[:, 1], d[:, 0])) % 90
    hist = np.zeros(90)
    np.add.at(hist, angle.astype(int) % 90, length)
    wrapped = np.convolve(np.r_[hist[-2:], hist, hist[:2]], np.ones(5), "valid")
    best = wrapped.argmax() + 0.5
    near = abs((angle - best + 45) % 90 - 45) < 3
    if not near.any():
        return best
    return best + np.average((angle[near] - best + 45) % 90 - 45, weights=length[near])


def levels(poly, inset=1.0):
    """Nested masses [height, polygon] for one building, squared to its axis."""
    turn = axis(poly)
    centre = poly.centroid
    flat = affinity.rotate(poly, -turn, origin=centre).buffer(0)
    if flat.geom_type != "Polygon" or flat.is_empty:
        return []
    x0, y0, x1, y1 = flat.bounds
    w, h = int((x1 - x0) / CELL) + 2, int((y1 - y0) / CELL) + 2
    if w * h > 4_000_000:
        return []
    xs, ys = np.meshgrid(
        x0 + (np.arange(w) + 0.5) * CELL, y0 + (np.arange(h) + 0.5) * CELL
    )
    c, s = np.cos(np.radians(turn)), np.sin(np.radians(turn))
    dx, dy = xs - centre.x, ys - centre.y
    col = ((centre.x + c * dx - s * dy - START) / STEP).astype(int)
    row = ((centre.y + s * dx + c * dy - START) / STEP).astype(int)
    if col.min() < 0 or row.min() < 0 or col.max() >= SIDE or row.max() >= SIDE:
        return []
    r0, c0 = row.min(), col.min()
    z = np.array(heights()[r0 : row.max() + 1, c0 : col.max() + 1])[row - r0, col - c0]
    z = z.astype("f") / 100

    def fill(p, value=1, into=None):
        m = np.zeros((h, w), "uint8") if into is None else into
        rings = [
            np.rint((np.asarray(r.coords) - [x0, y0]) / CELL - 0.5).astype("i")
            for r in [p.exterior, *p.interiors]
        ]
        cv2.fillPoly(m, rings, value)
        return m

    mask = fill(flat)
    core = mask.copy()
    n = max(1, round(2 * inset / CELL)) | 1
    core = cv2.erode(core, np.ones((n, n), "uint8"), borderValue=0)
    if core.sum() * CELL**2 < 12:
        core = mask
    values = z[core > 0]
    if len(values) < 20:
        return []
    # Split into height steps of at least three metres and 28 square metres.
    hist = np.histogram(values, np.arange(0, 345, 0.5))[0].astype("f")
    hist = cv2.GaussianBlur(hist[None], (0, 0), 1.6)[0]
    need = 14 / CELL**2 / 5
    peaks = [
        i
        for i in range(1, len(hist) - 1)
        if hist[i] >= hist[i - 1] and hist[i] > hist[i + 1] and hist[i] > need
    ]
    chosen = []
    for i in sorted(peaks, key=lambda i: -hist[i]):
        if all(abs(i - j) >= max(6, 0.12 * max(i, j)) for j in chosen):
            chosen.append(i)
    modes = sorted(chosen[:7])
    if not modes:
        modes = [int(np.median(values) * 2)]
    result = []
    previous = None
    for k, mode in enumerate(modes):
        near = values[abs(values - (mode + 0.5) / 2) < 1.5]
        top = float(np.median(near)) if len(near) else mode / 2
        if top < 2.6:
            # An open court or a yard inside the surveyed outline.
            previous = top
            continue
        if previous is None:
            region = [flat]
        else:
            above = ((z > (previous + top) / 2) & (mask > 0)).astype("uint8")
            size = 7 if top < 40 else 11
            kernel = np.ones((size, size), "uint8")
            above = cv2.morphologyEx(above, cv2.MORPH_CLOSE, kernel)
            above = cv2.morphologyEx(above, cv2.MORPH_OPEN, kernel)
            # Walls near the outline belong on it.
            region = []
            contours, _ = cv2.findContours(
                above, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
            )
            for contour in contours:
                if cv2.contourArea(contour) * CELL**2 < 28:
                    continue
                points = cv2.approxPolyDP(contour, 2.4, True)[:, 0]
                if len(points) < 3:
                    continue
                points = square(points.astype("f")) * CELL + [x0, y0] + CELL / 2
                part = make_valid(Polygon(points)).buffer(0)
                grown = part.buffer(1.6, join_style="mitre").intersection(flat)
                rim = flat.difference(flat.buffer(-1.6, join_style="mitre"))
                part = part.intersection(flat).union(grown.intersection(rim))
                part = part.buffer(0).buffer(-0.7, join_style="mitre")
                part = make_valid(part.buffer(0.7, join_style="mitre")).buffer(0)
                region += [p for p in polygons(part.intersection(flat)) if p.area > 25]
        previous = top
        for part in region:
            part = affinity.rotate(part, turn, origin=centre).simplify(0.25)
            for p in polygons(part):
                result.append([round(top, 1), p])
    return result


def square(points):
    """Snap nearly aligned edges of a rotated contour to the building's axes."""
    points = points.copy()
    n = len(points)
    for i in range(n):
        j = (i + 1) % n
        dx, dy = abs(points[j] - points[i])
        if dx < 0.27 * dy:
            points[[i, j], 0] = points[[i, j], 0].mean()
        elif dy < 0.27 * dx:
            points[[i, j], 1] = points[[i, j], 1].mean()
    return points


@lru_cache(maxsize=1)
def plants():
    with np.load(Path(__file__).with_name("corridor-imagery.npz")) as src:
        return int(src["step"]), cv2.GaussianBlur(src["plants"], (5, 5), 0)


def greenery(points):
    """Share of plant cover in the aerial survey at local coordinates, 0 to 1."""
    step, cover = plants()
    cells = np.floor((np.asarray(points) @ A.T + B) / step).astype(int)
    x, y = cells[:, 0], cells[:, 1]
    ok = (x >= 0) & (y >= 0) & (x < cover.shape[1]) & (y < cover.shape[0])
    result = np.zeros(len(cells))
    result[ok] = cover[y[ok], x[ok]] / 255
    return result


def inside(poly, spacing=1.0):
    x0, y0, x1, y1 = poly.bounds
    e, n = np.meshgrid(
        np.arange(x0, x1, spacing) + 0.3, np.arange(y0, y1, spacing) + 0.3
    )
    e, n = e.ravel(), n.ravel()
    take = contains_xy(poly, e, n)
    return np.column_stack([e[take], n[take]])


def returns(points):
    cells = ((np.asarray(points) - START) / STEP).astype(int).clip(1, SIDE - 2)
    return heights()[cells[:, 1], cells[:, 0]] / 100


def canopy_like(poly):
    """Trees are green and uneven, roofs are neither."""
    points = inside(poly)
    if len(points) < 12:
        return True
    rough = np.median(
        np.max(
            [returns(points + d) for d in ([0.8, 0], [-0.8, 0], [0, 0.8], [0, -0.8])],
            axis=0,
        )
        - np.min(
            [returns(points + d) for d in ([0.8, 0], [-0.8, 0], [0, 0.8], [0, -0.8])],
            axis=0,
        )
    )
    green = greenery(points).mean()
    return rough > 1.5 or (rough > 0.55 and green > 0.22) or green > 0.55


def canopy(solids):
    """Crown positions, heights and radii from returns outside every building."""
    lo, hi = np.array([BOXES[:, :2].min(axis=0), BOXES[:, 2:].max(axis=0)])
    corners = (
        np.array([[x, y] for x in (lo[0], hi[0]) for y in (lo[1], hi[1])]) - B
    ) @ np.linalg.inv(A.T)
    j0, i0 = ((corners.min(axis=0) - START) / STEP - 40).astype(int).clip(0)
    j1, i1 = ((corners.max(axis=0) - START) / STEP + 40).astype(int).clip(max=SIDE)
    z = np.array(heights()[i0:i1, j0:j1]).astype("f") / 100
    built = np.zeros(z.shape, "uint8")
    for _, _, rings in solids:
        ring = (np.asarray(rings[0]) - START) / STEP - 0.5 - [j0, i0]
        if ring.max() > 0:
            cv2.fillPoly(built, [np.rint(ring).astype("i")], 1)
    built = cv2.dilate(built, np.ones((5, 5), "uint8"))
    z[(built > 0) | (z > 32)] = 0
    smooth = cv2.GaussianBlur(z, (0, 0), 1.7)
    peak = (
        smooth
        >= cv2.dilate(smooth, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
    ) & (smooth > 2.6)
    rows, cols = np.nonzero(peak)
    points = np.column_stack([cols + j0, rows + i0]) * STEP + START + STEP / 2
    top = z[rows, cols]
    # Distance to the edge of the canopy limits each crown.
    room = (
        cv2.distanceTransform((z > 2).astype("uint8"), cv2.DIST_L2, 5)[rows, cols]
        * STEP
    )
    keep = (greenery(points) > 0.12) & (room > 0.6)
    drawn = points @ A.T + B
    keep &= np.any(
        [
            (drawn[:, 0] > b[0] - 40)
            & (drawn[:, 0] < b[2] + 40)
            & (drawn[:, 1] > b[1] - 40)
            & (drawn[:, 1] < b[3] + 160)
            for b in BOXES
        ],
        axis=0,
    )
    result = []
    for (e, n), h, r in zip(
        points[keep], np.maximum(top, smooth[rows, cols])[keep], room[keep]
    ):
        result.append(
            [
                round(float(e), 1),
                round(float(n), 1),
                round(float(min(h, 24)), 1),
                round(float(np.clip(r + 0.5, 1.3, min(5.5, 0.55 * h + 0.6))), 1),
            ]
        )
    print(len(result), "tree crowns")
    return result


def looks(solids):
    """Year built and main use for each solid from the assessor's parcel roll."""
    lots, facts = [], []
    for e, n, year, use in json.loads(ROLL.read_bytes()):
        lots.append((e, n))
        facts.append((year, use))
    tree = cKDTree(np.array(lots))
    result = []
    for _, z, rings in solids:
        p = Polygon(rings[0])
        near = tree.query_ball_point(p.centroid.coords[0], 22 + np.sqrt(p.area) / 2)
        close = [i for i in near if p.distance(Point(lots[i])) < 3] or near[:1]
        years = [facts[i][0] for i in close if 1850 < facts[i][0] < 2026]
        uses = [facts[i][1] for i in close]
        result.append(
            [
                int(np.median(years)) if years else 0,
                max(set(uses), key=uses.count) if uses else "",
            ]
        )
    return result


def fetch_roll():
    grid = AppGrid(MAP)
    limits = np.array([[x, y] for x in [0, MAP["width"]] for y in [0, MAP["height"]]])
    coords = (limits - B) @ np.linalg.inv(A.T)
    west, south = grid.lonlat(*coords.min(axis=0))
    east, north = grid.lonlat(*coords.max(axis=0))
    where = f"closed_roll_year='2025' AND within_box(the_geom,{north + 0.002},{west - 0.003},{south - 0.002},{east + 0.003})"
    # Only the year and class of use. No addresses, owners or values.
    found = set()
    for row in rows("wv5m-vpq2", "use_definition,year_property_built,the_geom", where):
        if row.get("the_geom"):
            e, n = grid.project(shape(row["the_geom"])).coords[0]
            year = int(float(row.get("year_property_built") or 0))
            found.add((round(e, 1), round(n, 1), year, row.get("use_definition", "")))
    ROLL.write_text(json.dumps(sorted(found)))
    print(len(found), "parcels on the roll")


def squared(poly):
    turn, centre = axis(poly), poly.centroid
    ring = np.asarray(affinity.rotate(poly, -turn, origin=centre).exterior.coords[:-1])
    whole = make_valid(Polygon(square(square(ring))))
    parts = [affinity.rotate(p, turn, origin=centre) for p in polygons(whole)]
    result = max(parts, key=lambda p: p.area, default=poly)
    return result if 0.85 < result.area / poly.area < 1.18 else poly


def one(item):
    number, height, rings = item
    poly = make_valid(Polygon(rings[0], rings[1:])).simplify(0.2)
    result = []
    for part in list(polygons(poly)):
        if height is None:
            if np.median(
                returns(inside(part)) if part.area > 20 else [0]
            ) < 19 and canopy_like(part):
                continue
            part = squared(part)
        if part.area < 22:
            continue
        parts = levels(part, inset=0.8)
        tops = [z for z, _ in parts]
        if not parts:
            continue
        if height is not None:
            # The survey must still agree with the recorded building.
            area = sum(p.area for z, p in parts[:1])
            weighted = np.median(
                np.repeat(tops, [max(1, int(p.area)) for _, p in parts])
            )
            if area < 0.5 * part.area or abs(weighted - height) > max(
                3.2, 0.24 * height
            ):
                continue
        result += [(number, z, p) for z, p in parts]
    return result


def add(solids, g, z, p):
    # Rounding can cross two close corners, so check the final rings.
    whole = Polygon(
        np.round(np.asarray(p.exterior.coords), 2),
        [np.round(np.asarray(r.coords), 2) for r in p.interiors],
    )
    for part in polygons(make_valid(whole)):
        if part.area < 20:
            continue
        rings = [part.exterior, *part.interiors]
        solids.append(
            [g, z, [np.asarray(r.coords[:-1]).round(2).tolist() for r in rings]]
        )


def towers(solids, facts):
    """For each solid, the main shaft of its building.

    A level joins the tallest one it touches when both come from one footprint,
    or when one stands on the other and the assessor gives both the same year.
    """
    shapes = [Polygon(r[0], r[1:]).buffer(0) for *_, r in solids]
    top = [z for _, z, _ in solids]
    beside = [[] for _ in solids]
    tree = STRtree(shapes)
    for i, j in tree.query(shapes, predicate="dwithin", distance=1.5).T:
        if i == j:
            continue
        same = solids[i][0] == solids[j][0]
        if not same and min(top[i], top[j]) > 0.45 * max(top[i], top[j]):
            small = min(shapes[i].area, shapes[j].area)
            same = (
                facts[i][0]
                and facts[i][0] == facts[j][0]
                and shapes[i].intersection(shapes[j]).area > 0.5 * small
            )
        if same:
            beside[i].append(int(j))

    def penthouse(i):
        return any(
            0.7 * top[i] < top[j] <= top[i] and shapes[i].area < 0.25 * shapes[j].area
            for j in beside[i]
        )

    result = list(range(len(solids)))
    small = [penthouse(i) for i in range(len(solids))]
    order = sorted(range(len(solids)), key=lambda i: (small[i], -top[i], i))
    rank = {i: n for n, i in enumerate(order)}
    for i in order:
        # Plant rooms follow the roof they stand on, lower levels the tallest one.
        near = [j for j in beside[i] if rank[j] < rank[i]]
        if small[i]:
            near = [j for j in near if top[j] <= top[i]] or near
        if near:
            result[i] = result[max(near, key=lambda j: (top[result[j]], -j))]
    return result


def build():
    old = json.loads((TMP / "buildings.json").read_bytes())
    extent = union_all([box(*b) for b in BOXES]).buffer(340)

    def screen(p):
        return Polygon(np.asarray(p.exterior.coords) @ A.T + B)

    keep_old = []
    survey = []
    for g, z, rings in old["solids"]:
        p = make_valid(Polygon(rings[0], rings[1:]))
        parts = list(polygons(p))
        if not parts:
            continue
        p = max(parts, key=lambda q: q.area)
        c = screen(p).centroid
        (keep_old if any(k.contains(c) for k in KEEP) else survey).append((g, z, p))
    fixed = STRtree([p for *_, p in keep_old])

    jobs = []
    for i, (h, rings) in enumerate(json.loads(FOOTPRINTS.read_bytes())):
        p = Polygon(rings[0])
        if not p.is_valid or h < 2.5:
            continue
        s = screen(p)
        if not extent.intersects(s) or any(k.contains(s.centroid) for k in KEEP):
            continue
        jobs.append((i, h, rings))
    print(len(jobs), "footprints to check")
    with ProcessPoolExecutor(4) as pool:
        found = [r for rows in pool.map(one, jobs, chunksize=64) for r in rows]
        used = {g for g, *_ in found}
        print(len(used), "footprints confirmed", len(found), "solids")
        shapes = [make_valid(Polygon(r[0])) for i, _, r in jobs if i in used]
        index = STRtree(shapes)
        # Whatever the survey shows outside confirmed footprints is newer.
        groups = {}
        for g, z, p in survey:
            groups.setdefault(g, []).append((z, p))
        rest = []
        for g, items in groups.items():
            whole = union_all([p for _, p in items])
            near = index.query(whole)
            if len(near):
                cover = union_all([index.geometries[i] for i in near])
                left = whole.difference(cover.buffer(0.8, join_style="mitre"))
            else:
                left = whole
            left = left.buffer(-1.8, join_style="mitre").buffer(1.8, join_style="mitre")
            for part in polygons(left):
                if part.area > 45:
                    part = part.simplify(0.9)
                    for q in polygons(make_valid(part)):
                        rest.append(
                            (100000 + len(rest), None, [list(q.exterior.coords)[:-1]])
                        )
        extra = [r for rows in pool.map(one, rest, chunksize=32) for r in rows]
    # Keep every other surveyed mass that nothing above has replaced.
    placed = [p for *_, p in found + extra]
    index = STRtree(placed)
    restored = 0
    for g, z, p in survey:
        near = index.query(p, predicate="intersects")
        cover = union_all(
            [placed[i] for i in near if placed[i].area > 0 and i < len(placed)]
        )
        tall = [
            extra_z
            for i in near
            for extra_z in [(found + extra)[i][1]]
            if placed[i].intersection(p).area > 0.4 * p.area
        ]
        missing = p.area - cover.intersection(p).area > 0.5 * p.area
        shorter = (
            z > 14
            and (not tall or max(tall) < 0.7 * z)
            and np.median(returns(inside(p))) > 0.8 * z
        )
        if (missing or shorter) and (z > 19 or not canopy_like(p)):
            extra.append((400000 + restored, z, squared(p)))
            restored += 1
    print(len(rest), "newer groups", len(extra), "solids", restored, "restored")
    streets = json.loads(OUTPUT.read_bytes())["streets"] + json.loads(
        (TMP / "decks.json").read_bytes()
    )
    roads = STRtree([LineString(r[3]) for r in streets])
    widths = [0.8 * r[1] for r in streets]
    lanes = king.carriageways().buffer(0.2)
    solids = []
    # Hand-drawn landmarks keep their survey ids, away from the footprints'.
    for g, z, p in keep_old:
        for q in polygons(p.difference(lanes)):
            add(solids, g + 1000000, z, q)
    for g, z, p in found + extra:
        if len(fixed.query(p, predicate="intersects")) and any(
            fixed.geometries[i].intersection(p).area > 0.3 * p.area
            for i in fixed.query(p, predicate="intersects")
        ):
            continue
        # Nothing may stand on a street or a freeway deck.
        crossed = roads.query(p, predicate="intersects")
        if len(crossed):
            clear = union_all([roads.geometries[i].buffer(widths[i]) for i in crossed])
            # Drop the slivers this leaves, then trim any corner that regrew.
            p = p.difference(clear).buffer(-1.7, join_style="mitre")
            p = p.buffer(1.7, join_style="mitre").difference(clear)
        for q in polygons(p.difference(lanes)):
            add(solids, g, z, q)
    # Low fittings must rest on a roof that still exists at their base height.
    tree = STRtree([Polygon(r[0], r[1:]).buffer(0) for _, _, r in solids])
    fittings = []
    for base, rise, points in old["equipment"]:
        p = Polygon(points)
        best = None
        for i in tree.query(p.centroid, predicate="intersects"):
            z = solids[i][1]
            if best is None or z > best:
                best = z
        if best is not None and abs(best - base) < 2.2 and rise + base - best > 0.7:
            fittings.append([best, round(min(rise + base - best, 6), 2), points])
    print(len(solids), "solids", len(fittings), "fittings")
    # From here on a solid's id is its position, so the renderer can look up
    # its place in the aerial survey, year and use.
    facts = looks(solids)
    tower = towers(solids, facts)
    for i, row in enumerate(solids):
        row[0] = i
    return {
        "solids": solids,
        "equipment": fittings,
        "looks": facts,
        "tower": tower,
        "canopy": canopy(solids),
    }


if __name__ == "__main__":
    import sys

    if "--reuse" not in sys.argv:
        fetch()
        fetch_roll()
    result = build()
    (TMP / "outlines.json").write_text(json.dumps(result, separators=(",", ":")))
