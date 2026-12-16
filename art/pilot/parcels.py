"""Separate attached low-rise roofs with DataSF active parcel outlines."""

import gzip
import json
from functools import lru_cache
from pathlib import Path

import numpy as np
from shapely import Polygon, STRtree, box, make_valid, union_all
from shapely.geometry import shape

from city_data import AppGrid, rows
from lidar import BOXES, MAP, A, B

FILE = Path(__file__).with_name("parcels.json.gz")


def fetch():
    grid = AppGrid(MAP)
    # Use only the boundary geometry. We don't need names, addresses or owners.
    extent = union_all([box(*b) for b in BOXES]).buffer(320)
    limits = np.array([[x, y] for x in [0, MAP["width"]] for y in [0, MAP["height"]]])
    coords = (limits - B) @ np.linalg.inv(A.T)
    west, south = grid.lonlat(*coords.min(axis=0))
    east, north = grid.lonlat(*coords.max(axis=0))
    where = f"active=true AND within_box(shape,{north + 0.002},{west - 0.003},{south - 0.002},{east + 0.003})"
    seen = set()
    for row in rows("acdm-wktn", "shape", where):
        if not row.get("shape"):
            continue
        for part in shape(row["shape"]).geoms:
            poly = grid.project(part).simplify(0.15)
            if not 30 < poly.area < 9000:
                continue
            if not extent.intersects(Polygon(np.array(poly.exterior.coords) @ A.T + B)):
                continue
            pts = tuple(map(tuple, np.round(np.asarray(poly.exterior.coords[:-1]), 2)))
            if len(pts) > 2:
                seen.add(pts)
    if not seen:
        raise ValueError("No active parcels")
    print(len(seen), "distinct lot boundaries")
    FILE.write_bytes(
        gzip.compress(json.dumps(sorted(seen), separators=(",", ":")).encode(), mtime=0)
    )


@lru_cache(maxsize=1)
def lots():
    return STRtree(
        [
            make_valid(Polygon(ring))
            for ring in json.loads(gzip.decompress(FILE.read_bytes()))
        ]
    )


def polygons(geometry):
    if geometry.is_empty:
        return
    if geometry.geom_type == "Polygon":
        yield geometry
    elif hasattr(geometry, "geoms"):
        for part in geometry.geoms:
            yield from polygons(part)


def split(row, index):
    """Only divide walls and roofs with substantial coverage from two lots."""
    group, z, rings = row
    if z > 32:
        return [row]
    roof = Polygon(rings[0], rings[1:])
    if roof.area < 100 or not roof.is_valid:
        return [row]
    x, y = np.array(roof.centroid.coords[0]) @ A.T + B
    if y > 18600 and (x < 1400 or 8200 < x < 9300 or y > 23600):
        return [row]
    candidates = index.query(roof)
    if len(candidates) < 2:
        return [row]
    pieces = []
    remaining = roof
    for i in sorted(candidates):
        lot = index.geometries[i]
        part = remaining.intersection(lot)
        if part.area < 35:
            continue
        pieces.append((group * 31 + int(i), part))
        remaining = remaining.difference(lot)
    if len(pieces) < 2 or remaining.area > roof.area * 0.30:
        return [row]
    pieces.append((group, remaining))
    return [
        (style, z, [list(r.coords)[:-1] for r in [p.exterior, *p.interiors]])
        for style, part in pieces
        for p in polygons(part)
        if p.area > 1e-7
    ]


if __name__ == "__main__":
    fetch()
