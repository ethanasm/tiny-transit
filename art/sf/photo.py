"""The aerial survey on the city map's own grid.

USDA's May 2022 photographs (public domain, 60 cm) cover the whole city in one
light. NOAA's 2025 photographs on the Market Street map are sharper, but they
stop short of the southwest and their winter shadows leave a visible join.
A roof is displaced from its footprint in proportion to its height, so
register() measures that lean before a roof is painted.

Positions are metres on the flat map plane: east from the western edge and
south from the northern edge.
"""

import itertools
import json
import re
import sys
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from functools import lru_cache
from urllib.request import urlopen

import cv2
import numpy as np
from geometry import DX, DY, INPUT, NORTH, ROOT, WEST, H, W, height

sys.path.insert(0, str(ROOT / "art/pilot"))
from aerial import balance, outline

S = 64
LIFT = 0.125 * S
PX = W * S / (DX * 111320 * np.cos(np.radians(37.77)))
PY = H * S / (DY * 110990)
CELL = 0.25
COLS, ROWS = int(W * S / PX / CELL), int(H * S / PY / CELL)
# Hills at the southern edge are drawn from ground beyond it.
ROWS += 2048
PHOTO = INPUT / "city-photo.npy"
LEANS = INPUT / "leans.npz"
BAY = INPUT / "bay.npy"
# Water north of the Bay Bridge's first span, between the shore and its tower.
BRIDGE_SHADE = (
    np.int32([[1118.5, 383.5], [1120, 380.5], [1129, 374], [1131, 376], [1123, 385]])
    * 8
)
LAGOON = 2170, 4400
BASE = "https://coastalimagery.blob.core.windows.net/digitalcoast/"
NAIP = "CA_NAIP_2022_9868/"
FRAMES = r"m_37122(?:12_[ns]e|1[34]_[ns][ew]|20_ne|2[12]_n[ew])_10_060_2022051[89]"
CHUNK = 512


def flat(points):
    """Map pixels at ground level to metres on the flat plane."""
    p = np.asarray(points, "f8")
    x, y = p[..., 0], p[..., 1]
    v = y
    # Slowly convergent where a hill rises almost as fast as it is drawn.
    for _ in range(40):
        last = v
        v = y + LIFT * height(x.ravel() / S, v.ravel() / S).reshape(x.shape)
        if abs(v - last).max(initial=0) < 0.05:
            break
    return np.stack([x / PX, v / PY], axis=-1)


def surface(x, y, w, h, step=8):
    """The nearest ground under each pixel of a window, in metres on the plane.

    A slope steeper than the drawing angle folds over itself. Walking up from
    the south and keeping the highest line so far leaves only what is visible.
    """
    cols = np.arange(-step, w + 2 * step, step, dtype="f")
    rows = np.arange(-step, h + 2 * step, step, dtype="f")
    tall = 330 * LIFT
    v = np.arange(y - step, y + h + step + tall, 4.0)
    out = np.empty((len(rows), len(cols), 2), "f")
    for i, c in enumerate(cols):
        drawn = v - LIFT * height(np.full(len(v), (x + c) / S), v / S)
        crest = np.minimum.accumulate(drawn[::-1])[::-1]
        out[:, i, 0] = (x + c) / PX
        out[:, i, 1] = np.interp(y + rows, crest, v) / PY
    ij = np.mgrid[0:h, 0:w].astype("f") / step + 1
    return cv2.remap(out, ij[1], ij[0], cv2.INTER_LINEAR)


def degrees(e, s):
    return WEST + e * PX * DX / (W * S), NORTH - s * PY * DY / (H * S)


def mosaic(west=0, north=0, east=None, south=None):
    """Resample the survey once. Bounds are in metres, the whole map by default."""
    import rasterio
    from pyproj import Transformer
    from rasterio.windows import from_bounds

    east = east or COLS * CELL
    south = south or ROWS * CELL
    mode = "r+" if PHOTO.exists() else "w+"
    out = np.lib.format.open_memmap(PHOTO, mode, "uint8", (ROWS, COLS, 3))
    c0, c1 = int(west / CELL), min(COLS, int(east / CELL))
    r0, r1 = int(north / CELL), min(ROWS, int(south / CELL))
    grid = np.array(
        [
            [x, y]
            for x in np.linspace(west, east, 9)
            for y in np.linspace(north, south, 9)
        ]
    )
    to_map = Transformer.from_crs(4326, 26910, always_xy=True)
    edge = np.array(to_map.transform(*degrees(grid[:, 0], grid[:, 1]))).T
    page = urlopen(BASE + NAIP + "index.html").read().decode()
    for name in sorted(set(re.findall(FRAMES, page))):
        with rasterio.open(BASE + NAIP + name + ".tif") as src:
            b = src.bounds
            left, bottom = np.maximum(edge.min(axis=0) - 5, [b.left, b.bottom])
            right, top = np.minimum(edge.max(axis=0) + 5, [b.right, b.top])
            if left >= right or bottom >= top:
                continue
            window = from_bounds(left, bottom, right, top, src.transform)
            window = window.round_offsets().round_lengths()
            data = np.moveaxis(src.read([1, 2, 3], window=window), 0, -1)
            to_px = src.window_transform(window)
        data = np.ascontiguousarray(data)
        # The outermost pixels of a frame fade to black.
        valid = cv2.erode(data.any(axis=2).astype("uint8"), np.ones((9, 9), "uint8"))
        valid[:4] = valid[-4:] = valid[:, :4] = valid[:, -4:] = 0

        def resample(chunk, data=data, valid=valid, to_px=to_px):
            r, c = chunk
            h, w = min(CHUNK, r1 - r), min(CHUNK, c1 - c)
            e = (c + np.array([0.5, w - 0.5, 0.5])) * CELL
            s = (r + np.array([0.5, 0.5, h - 0.5])) * CELL
            u, v = to_map.transform(*degrees(e, s))
            u = np.float32((np.array(u) - to_px.c) / to_px.a - 0.5)
            v = np.float32((np.array(v) - to_px.f) / to_px.e - 0.5)
            if (
                u.max() < 0
                or v.max() < 0
                or u.min() > data.shape[1]
                or v.min() > len(data)
            ):
                return
            j0, i0 = max(0, int(u.min()) - 3), max(0, int(v.min()) - 3)
            j1, i1 = int(u.max()) + 4, int(v.max()) + 4
            m = cv2.getAffineTransform(
                np.float32([[0, 0], [w - 1, 0], [0, h - 1]]),
                np.stack([u - j0, v - i0], axis=1),
            )
            inv = cv2.WARP_INVERSE_MAP
            part = np.s_[i0:i1, j0:j1]
            tile = cv2.warpAffine(data[part], m, (w, h), flags=inv | cv2.INTER_CUBIC)
            good = cv2.warpAffine(valid[part], m, (w, h), flags=inv) > 0
            area = np.s_[r : r + h, c : c + w]
            good &= ~out[area].any(axis=2)
            out[area][good] = balance(tile)[good]

        chunks = itertools.product(range(r0, r1, CHUNK), range(c0, c1, CHUNK))
        with ThreadPoolExecutor(4) as pool:
            for _ in pool.map(resample, chunks):
                pass
        print(name, flush=True)


@lru_cache(maxsize=1)
def photo():
    return np.load(PHOTO, mmap_mode="r")


def crop(array, c0, r0, c1, r1):
    """A copy of a photo window, with zeros beyond the map."""
    h, w = array.shape[:2]
    a, b, c, d = max(c0, 0), max(r0, 0), min(c1, w), min(r1, h)
    out = np.zeros((r1 - r0, c1 - c0, *array.shape[2:]), array.dtype)
    if a < c and b < d:
        out[b - r0 : d - r0, a - c0 : c - c0] = array[b:d, a:c]
    return out


def match(job):
    """Best lean of one roof near a starting guess, with a contrast score."""
    ring, guess, reach = job
    points, normals = outline([ring])
    if points is None:
        return *guess, 0
    if len(points) > 400:
        pick = np.linspace(0, len(points) - 1, 400).astype(int)
        points, normals = points[pick], normals[pick]
    guess = np.asarray(guess, "f")
    pad = reach + 2
    c0, r0 = np.floor((points.min(axis=0) + guess - pad) / CELL).astype(int)
    c1, r1 = np.ceil((points.max(axis=0) + guess + pad) / CELL).astype(int)
    grey = cv2.cvtColor(crop(photo(), c0, r0, c1, r1), cv2.COLOR_RGB2GRAY)
    grey = cv2.GaussianBlur(np.sqrt(grey.astype("f")), (0, 0), 1.3)
    gx = np.clip(cv2.Sobel(grey, cv2.CV_32F, 1, 0, scale=1 / 8), -0.9, 0.9)
    gy = np.clip(cv2.Sobel(grey, cv2.CV_32F, 0, 1, scale=1 / 8), -0.9, 0.9)
    base = points / CELL - 0.5 - [c0, r0]
    nx, ny = normals.T

    def score(offsets):
        spots = np.rint(base[None] + offsets[:, None] / CELL).astype(int)
        c = spots[..., 0].clip(0, gx.shape[1] - 1)
        r = spots[..., 1].clip(0, gx.shape[0] - 1)
        return np.abs(gx[r, c] * nx + gy[r, c] * ny).mean(axis=1)

    axis = np.arange(-reach, reach + 0.01, 0.5 if reach < 14 else 0.75)
    offsets = np.stack(np.meshgrid(axis, axis), axis=-1).reshape(-1, 2)
    offsets = offsets[np.hypot(*offsets.T) <= reach] + guess
    values = np.concatenate(
        [score(o) for o in np.array_split(offsets, len(offsets) // 1500 + 1)]
    )
    # Prefer the smaller correction when two edges fit equally well.
    values -= 0.02 * np.hypot(*(offsets - guess).T) / max(reach, 1)
    best = offsets[values.argmax()]
    return *best, (values.max() - np.median(values)) / (values.std() + 0.02)


def register(rows, jobs=4):
    """Lean in metres for (ring, z) rows. Clear roofs predict the unclear ones."""
    from scipy.spatial import cKDTree

    z = np.array([r[1] for r in rows])
    centres = np.array([r[0].mean(axis=0) for r in rows])
    area = np.array([cv2.contourArea(np.float32(r[0])) for r in rows])
    with ProcessPoolExecutor(jobs) as pool:
        first = np.flatnonzero((z > 6) & (area > 90))
        work = [(rows[i][0], (0, 0), 0.42 * z[i] + 1.5) for i in first]
        found = np.array(list(pool.map(match, work, chunksize=32)))
        ratio = found[:, :2] / z[first, None]
        weight = found[:, 2] * np.sqrt(np.minimum(z[first], 60))
        _, near = cKDTree(centres[first]).query(centres, k=min(60, len(first)))
        guess = np.zeros((len(rows), 2))
        for k in range(2):
            value, w = ratio[near, k], weight[near]
            order = np.argsort(value, axis=1)
            total = np.cumsum(np.take_along_axis(w, order, 1), axis=1)
            mid = (total < total[:, -1:] / 2).sum(axis=1).clip(0, near.shape[1] - 1)
            guess[:, k] = np.take_along_axis(value, order, 1)[np.arange(len(rows)), mid]
        work = [
            (rows[i][0], guess[i] * z[i], 1.2 + 0.07 * z[i]) for i in range(len(rows))
        ]
        result = np.array(list(pool.map(match, work, chunksize=64)))
    weak = result[:, 2] < 2
    result[weak, :2] = (guess * z[:, None])[weak]
    print(
        "lean per metre",
        np.abs(guess).mean(axis=0).round(3),
        "weak",
        weak.mean().round(3),
    )
    return result[:, :2]


def bay():
    """Open bay water at eight pixels a unit, east of the Golden Gate.

    The shoreline survey counts the basins between piers as land. Water is the
    only thing that wide which reflects almost no infrared.
    """
    seen = cv2.GaussianBlur(np.load(INPUT / "aerial.npy"), (0, 0), 2).astype("f")
    r, g, b, near = cv2.split(seen)
    # The shade of a bridge is bluer than the water.
    wet = ((g - near) / (g + near + 1) > 0.15) & (g > 1.12 * r)
    wet &= b < 1.12 * g
    wet = wet.astype("uint8")
    # The Bay Bridge shades the water beside its first span almost to black.
    span = np.zeros_like(wet)
    cv2.fillPoly(span, [BRIDGE_SHADE], 1)
    wet[(span > 0) & (seen.max(axis=2) < 75)] = 1
    wet[:, : 440 * 8] = 0
    disc = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    _, parts, facts, _ = cv2.connectedComponentsWithStats(
        cv2.morphologyEx(wet, cv2.MORPH_OPEN, disc), connectivity=4
    )
    open_sea = 1 + facts[1:, cv2.CC_STAT_AREA].argmax()
    # Crissy Field's tidal lagoon is mapped as marsh.
    dry = np.uint8((parts != open_sea) & (parts != parts[LAGOON]))
    # Glints and passing ferries leave small gaps.
    _, parts, facts, _ = cv2.connectedComponentsWithStats(dry, connectivity=4)
    small = facts[:, cv2.CC_STAT_AREA] < 1200
    shore = np.uint8(255) * ((dry == 0) | small[parts])
    # Surf along Crissy Field.
    surf = np.s_[1400:2140, 3300:4760]
    shore[surf] = cv2.morphologyEx(shore[surf], cv2.MORPH_CLOSE, np.ones((13, 13)))
    np.save(BAY, shore)


def looks(centres, sizes):
    """Year built and use of each building from the assessor's 2025 roll."""
    from scipy.spatial import cKDTree

    lots, facts = [], []
    for row in json.loads((INPUT / "roll.json").read_bytes()):
        lon, lat = row["the_geom"]["coordinates"]
        lots.append(((lon - WEST) * W * S / DX / PX, (NORTH - lat) * H * S / DY / PY))
        facts.append(
            (
                int(float(row.get("year_property_built") or 0)),
                row.get("use_definition", ""),
            )
        )
    lots, at = np.unique(np.round(lots, 1), axis=0, return_index=True)
    distance, near = cKDTree(lots).query(centres)
    result = []
    for d, i, size in zip(distance, near, sizes, strict=True):
        year, use = facts[at[i]] if d < 8 + np.sqrt(size) else (0, "")
        result.append(
            (year if 1850 < year < 2027 else 0, "Residential" in use, bool(use))
        )
    return np.array(result, "i")


def prepare(cells):
    """Measure every building the given z6 cells draw."""
    from blocks_data import BLOCKS

    seen = {}
    for col, row in cells:
        items = json.loads((BLOCKS / f"{col}_{row}.json").read_bytes())
        for p, z, g, _ in items.get("building", []):
            seen.setdefault((g, p[0][0], p[0][1]), (np.array(p), z))
    keys = sorted(seen)
    rows = [(flat(seen[k][0]), seen[k][1]) for k in keys]
    leans = register(rows)
    centres = np.array([r[0].mean(axis=0) for r in rows])
    sizes = [cv2.contourArea(np.float32(r[0])) for r in rows]
    np.savez(LEANS, keys=np.array(keys), leans=leans, looks=looks(centres, sizes))
    print(len(keys), "buildings")


if __name__ == "__main__":
    bay()
    mosaic()
    prepare(json.loads((INPUT / "cells.json").read_bytes()))
