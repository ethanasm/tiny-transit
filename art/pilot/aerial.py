"""Line the aerial survey up with the roofs and paint them from it.

NOAA NGS February 2025 RGB (CC0) and USDA NAIP May 2022 (public domain) near
Castro, the same tiles as corridor_imagery.py at their full resolution. The
mosaic is not a true orthophoto: a roof sits away from its footprint by an
amount that grows with height. register() measures that lean for each roof and
coverage() records which roof is visible in every half metre of the photograph,
so a street or a low roof is never painted with a neighbouring tower's wall.
"""

import hashlib
import json
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache

import cv2
import numpy as np
from shapely.geometry import Polygon

from lidar import BOXES, LAT, LON, TMP, A, B

CELL = 0.25
PHOTO = TMP / "aerial.npy"
COVER = TMP / "cover.npy"
# Of the source pixels in tile order. Review the imagery before changing it.
SHA256 = "0397a1126941f79e93d120aa20740e5771790c3c1dfef7eeabb2c3704c782015"
INVERSE = np.linalg.inv(A)


def extent():
    corners = np.array(
        [[x, y] for x0, y0, x1, y1 in BOXES for x in (x0, x1) for y in (y0, y1 + 1200)]
    )
    local = (corners - B) @ INVERSE.T
    return np.floor(local.min(axis=0) - 30), np.ceil(local.max(axis=0) + 30)


LOW, HIGH = extent()
WIDTH, HEIGHT = (int(v) for v in np.rint((HIGH - LOW) / CELL))


def fetch():
    """Resample both surveys once onto a local east/north grid (north up)."""
    import rasterio
    from pyproj import Transformer
    from rasterio.windows import from_bounds

    from corridor_imagery import BASE, NAIP, NAIP_TILES, NGS_TILES, NOAA

    draft = PHOTO.with_suffix(".part")
    out = np.lib.format.open_memmap(draft, "w+", "uint8", (HEIGHT, WIDTH, 3))
    known = np.zeros((HEIGHT, WIDTH), bool)
    digest = hashlib.sha256()
    for dataset, tiles, epsg in [(NOAA, NGS_TILES, 6339), (NAIP, NAIP_TILES, 26910)]:
        to_map = Transformer.from_crs(4326, epsg, always_xy=True)

        def survey(e, n, to_map=to_map):
            lon = LON + e / (111320 * np.cos(np.radians(LAT)))
            return to_map.transform(lon, LAT + n / 110540)

        edge = np.array(
            [
                survey(e, n)
                for e in np.linspace(LOW[0], HIGH[0], 9)
                for n in np.linspace(LOW[1], HIGH[1], 9)
            ]
        )
        for name in tiles:
            with rasterio.open(BASE + dataset + name + ".tif") as src:
                b = src.bounds
                left, bottom = np.maximum(edge.min(axis=0) - 5, [b.left, b.bottom])
                right, top = np.minimum(edge.max(axis=0) + 5, [b.right, b.top])
                if left >= right or bottom >= top:
                    continue
                window = from_bounds(left, bottom, right, top, src.transform)
                window = window.round_offsets().round_lengths()
                bands = [1, 2, 3, 5] if src.count > 4 else [1, 2, 3]
                data = np.moveaxis(src.read(bands, window=window), 0, -1)
                grid = src.window_transform(window)
            digest.update(np.ascontiguousarray(data))
            valid = data[..., 3] > 200 if data.shape[2] > 3 else data.any(axis=2)
            data = np.ascontiguousarray(data[..., :3])
            valid = valid.astype("uint8")
            for y in range(0, HEIGHT, 512):
                for x in range(0, WIDTH, 512):
                    h, w = min(512, HEIGHT - y), min(512, WIDTH - x)
                    # The projections are affine to a millimetre over one block.
                    e = LOW[0] + (x + np.array([0.5, w - 0.5, 0.5])) * CELL
                    n = HIGH[1] - (y + np.array([0.5, 0.5, h - 0.5])) * CELL
                    u, v = survey(e, n)
                    c = np.float32((u - grid.c) / grid.a - 0.5)
                    r = np.float32((v - grid.f) / grid.e - 0.5)
                    i0, j0 = int(r.min()) - 2, int(c.min()) - 2
                    if (
                        i0 < 0
                        or j0 < 0
                        or r.max() + 3 > len(data)
                        or c.max() + 3 > data.shape[1]
                    ):
                        i0, j0 = max(i0, 0), max(j0, 0)
                        if (
                            r.max() < 0
                            or c.max() < 0
                            or i0 >= len(data)
                            or j0 >= data.shape[1]
                        ):
                            continue
                    i1, j1 = int(r.max()) + 4, int(c.max()) + 4
                    matrix = cv2.getAffineTransform(
                        np.float32([[0, 0], [w - 1, 0], [0, h - 1]]),
                        np.stack([c - j0, r - i0], axis=1),
                    )
                    flags = cv2.WARP_INVERSE_MAP
                    tile = cv2.warpAffine(
                        data[i0:i1, j0:j1],
                        matrix,
                        (w, h),
                        flags=flags | cv2.INTER_CUBIC,
                    )
                    good = (
                        cv2.warpAffine(valid[i0:i1, j0:j1], matrix, (w, h), flags=flags)
                        > 0
                    )
                    area = np.s_[y : y + h, x : x + w]
                    good &= ~known[area]
                    if epsg == 26910:
                        tile = balance(tile)
                    out[area][good] = tile[good]
                    known[area] |= good
            print(name, round(known.mean(), 3), flush=True)
    if digest.hexdigest() != SHA256:
        draft.unlink()
        raise ValueError(f"Source imagery changed: {digest.hexdigest()}")
    # Only a checked download may replace the file that --reuse trusts.
    draft.replace(PHOTO)


@lru_cache(maxsize=1)
def photo():
    return np.load(PHOTO, mmap_mode="r")


def pixel(points):
    return (np.asarray(points) - [LOW[0], HIGH[1]]) / [CELL, -CELL] - 0.5


def balance(tile):
    """Remove the summer haze from the USDA frames so they sit beside NOAA's."""
    low, high = np.array([42, 58, 74]), np.array([226, 226, 226])
    return np.clip((tile - low) / (high - low) * 222 + 14, 0, 255).astype("uint8")


def tone(rgb):
    """Neutralise blue winter shadow and hold back white roofs. 0-255 in and out."""
    rgb = rgb.astype("f")
    luma = rgb @ np.float32([0.3, 0.59, 0.11])
    blue = rgb[..., 2] - rgb[..., 0]
    shade = np.clip((128 - luma) / 48, 0, 1) * np.clip((blue - 4) / 16, 0, 1)
    if min(shade.shape) > 3:
        # A broad core with a soft edge keeps detail inside the shadow.
        shade = cv2.GaussianBlur(cv2.medianBlur(np.float32(shade), 5), (0, 0), 1.4)
    # Skylight has no useful colour, so shadow keeps its detail in grey.
    dim = 74 + 1.05 * luma
    grey = dim[..., None] * np.float32([0.975, 0.99, 1.02]) + 0.12 * (
        rgb - luma[..., None]
    )
    # White roofs in half shade read as lilac without this.
    pull = np.clip(blue / 34, 0, 1) * np.where(
        (blue > 50) & (rgb[..., 1] > rgb[..., 0] + 42), 0.35, 0.88
    )
    rgb = rgb + pull[..., None] * (luma[..., None] * np.float32([1.0, 1.0, 1.01]) - rgb)
    rgb += shade[..., None] * (grey - rgb)
    # The winter frames record red tile and brick as pink.
    warm = np.clip((rgb[..., 0] - rgb[..., 1] - 10) / 22, 0, 1)[..., None]
    red = np.stack(
        [
            0.93 * rgb[..., 0],
            1.07 * rgb[..., 1],
            np.minimum(rgb[..., 2], 0.94 * rgb[..., 1]),
        ],
        axis=-1,
    )
    rgb = rgb + 0.85 * warm * (red - rgb)
    rgb = np.where(rgb > 165, 165 + 66 * (1 - np.exp(-(rgb - 165) / 66)), rgb)
    return np.clip(rgb * np.float32([1.0, 1.005, 0.965]) + [3, 3, 3], 0, 255)


def walls(solids, leans):
    """Real wall colour, from the side of a leaning building the camera saw."""
    cover = np.load(COVER, mmap_mode="r")
    result = np.zeros((len(solids), 4), "uint8")
    for i, (_, z, rings) in enumerate(solids):
        lean = leans[i, :2]
        length = np.hypot(*lean)
        points, normals = outline(rings[:1])
        if length < 1.6 or points is None:
            continue
        ring = np.asarray(rings[0])
        turn = np.sign(
            np.sum(
                ring[:, 0] * np.roll(ring[:, 1], -1)
                - np.roll(ring[:, 0], -1) * ring[:, 1]
            )
        )
        facing = (normals * -turn) @ (lean / length) < -0.35
        if facing.sum() < 6:
            continue
        spots = (
            points[facing][:, None] + np.linspace(0.3, 0.85, 7)[None, :, None] * lean
        ).reshape(-1, 2)
        half = np.rint((spots - [LOW[0], HIGH[1]]) / [0.5, -0.5] - 0.5).astype(int)
        full = np.rint(pixel(spots)).astype(int)
        ok = (
            (half >= 0).all(axis=1)
            & (half[:, 0] < cover.shape[1])
            & (half[:, 1] < cover.shape[0])
        )
        ok &= (full[:, 0] < WIDTH) & (full[:, 1] < HEIGHT)
        half, full = half[ok], full[ok]
        seen = cover[half[:, 1], half[:, 0]] == 65535
        if seen.sum() < 25:
            continue
        rgb = photo()[full[seen, 1], full[seen, 0]]
        # The brighter half is wall, the darker half mostly windows.
        light = rgb.sum(axis=1)
        rgb = tone(rgb[light >= np.median(light)][None])[0]
        color = np.median(rgb, axis=0)
        color = color.mean() + 0.75 * (color - color.mean())
        result[i] = [*np.clip(color, 0, 255), 255]
    print("wall colours measured", (result[:, 3] > 0).mean().round(3))
    return result


def outline(rings, step=0.5):
    """Points along the walls with their outward-facing normals."""
    points, normals = [], []
    for ring in rings:
        p = np.asarray(ring, "f")
        for a, b in zip(p, np.roll(p, -1, axis=0)):
            d = b - a
            length = np.hypot(*d)
            if length < 1:
                continue
            t = (np.arange(max(1, int(length / step))) + 0.5) / max(
                1, int(length / step)
            )
            points.append(a + t[:, None] * d)
            normals.append(np.repeat([[-d[1], d[0]]], len(t), axis=0) / length)
    return (np.vstack(points), np.vstack(normals)) if points else (None, None)


def match(job):
    """Best lean of one roof near a starting guess, with a contrast score."""
    _, rings, guess, reach = job
    points, normals = outline(rings)
    if points is None:
        return 0, 0, 0
    if len(points) > 500:
        pick = np.linspace(0, len(points) - 1, 500).astype(int)
        points, normals = points[pick], normals[pick]
    span = reach + 2
    centre = np.asarray(guess, "f")
    lo = pixel([points.min(axis=0) + centre - span])[0]
    hi = pixel([points.max(axis=0) + centre + span])[0]
    x0, x1 = int(max(0, lo[0])), int(min(WIDTH, hi[0] + 2))
    y0, y1 = int(max(0, hi[1])), int(min(HEIGHT, lo[1] + 2))
    if x1 - x0 < 8 or y1 - y0 < 8:
        return *centre, 0
    grey = cv2.cvtColor(np.array(photo()[y0:y1, x0:x1]), cv2.COLOR_RGB2GRAY)
    grey = cv2.GaussianBlur(np.sqrt(grey.astype("f")), (0, 0), 1.1)
    gx = cv2.Sobel(grey, cv2.CV_32F, 1, 0, scale=1 / 8)
    gy = cv2.Sobel(grey, cv2.CV_32F, 0, 1, scale=1 / 8)
    limit = 0.9
    gx, gy = np.clip(gx, -limit, limit), np.clip(gy, -limit, limit)
    base = pixel(points) - [x0, y0]
    nx, ny = normals[:, 0], -normals[:, 1]

    def score(offsets):
        shift = offsets / [CELL, -CELL]
        c = np.rint(base[None, :, 0] + shift[:, None, 0]).astype(int)
        r = np.rint(base[None, :, 1] + shift[:, None, 1]).astype(int)
        ok = (c >= 0) & (r >= 0) & (c < gx.shape[1]) & (r < gx.shape[0])
        c, r = c.clip(0, gx.shape[1] - 1), r.clip(0, gx.shape[0] - 1)
        return (np.abs(gx[r, c] * nx + gy[r, c] * ny) * ok).mean(axis=1)

    step = 0.5 if reach < 14 else 0.75
    axis = np.arange(-reach, reach + 0.01, step)
    offsets = np.stack(np.meshgrid(axis, axis), axis=-1).reshape(-1, 2)
    offsets = offsets[np.hypot(*offsets.T) <= reach] + centre
    values = np.concatenate(
        [
            score(o)
            for o in np.array_split(
                offsets, max(1, len(offsets) * len(points) // 2_000_000 + 1)
            )
        ]
    )
    # Prefer the smaller correction when two edges fit equally well.
    values = values - 0.02 * np.hypot(*(offsets - centre).T) / max(reach, 1)
    i = values.argmax()
    fine = np.arange(-0.5, 0.51, 0.25)
    near = offsets[i] + np.stack(np.meshgrid(fine, fine), axis=-1).reshape(-1, 2)
    v = score(near)
    contrast = (v.max() - np.median(values)) / (values.std() + 0.02)
    return *near[v.argmax()], contrast


def register(solids):
    """Measure tall roofs first, then let them predict the lean of low ones."""
    centres = np.array([np.mean(r[0], axis=0) for _, _, r in solids])
    z = np.array([s[1] for s in solids])
    area = np.array([Polygon(r[0]).area for _, _, r in solids])
    result = np.zeros((len(solids), 3), "f")
    with ProcessPoolExecutor(4) as pool:
        first = np.flatnonzero((z > 9) & (area > 130))
        jobs = [(z[i], solids[i][2], (0, 0), 0.42 * z[i] + 1.5) for i in first]
        found = np.array(list(pool.map(match, jobs, chunksize=16)))
        ratio = found[:, :2] / z[first, None]
        weight = found[:, 2] * np.sqrt(np.minimum(z[first], 60))

        def predict(c, skip=None):
            d = np.hypot(*(centres[first] - c).T)
            w = weight * np.exp(-((d / 130) ** 2)) * (d > 0.1 if skip else 1)
            pick = np.argsort(-w)[:40]
            w = w[pick] + 1e-9
            # A weighted median ignores the occasional false edge.
            out = []
            for k in range(2):
                order = np.argsort(ratio[pick, k])
                total = np.cumsum(w[order])
                out.append(ratio[pick, k][order][np.searchsorted(total, total[-1] / 2)])
            return np.array(out)

        guess = np.array([predict(c, True) for c in centres])
        jobs = [
            (z[i], solids[i][2], guess[i] * z[i], 1.2 + 0.07 * z[i])
            for i in range(len(solids))
        ]
        result[:] = list(pool.map(match, jobs, chunksize=32))
    weak = result[:, 2] < 2
    result[weak, :2] = (guess * z[:, None])[weak]
    print(
        "lean per metre of height",
        np.round(np.abs(result[:, :2] / z[:, None]).mean(axis=0), 3),
        "weak",
        weak.mean().round(3),
    )
    return result


def coverage(solids, leans):
    """Solid seen at each half metre of the photograph, 0 for open ground."""
    h, w = HEIGHT // 2 + 1, WIDTH // 2 + 1
    cover = np.zeros((h, w), "uint16")

    def path(p):
        return np.rint((np.asarray(p) - [LOW[0], HIGH[1]]) / [0.5, -0.5] - 0.5).astype(
            "i"
        )

    for i in np.argsort([s[1] for s in solids], kind="stable"):
        _, _, rings = solids[i]
        lean = leans[i, :2]
        ring = np.asarray(rings[0])
        for a, b in zip(ring, np.roll(ring, -1, axis=0)):
            cv2.fillConvexPoly(
                cover, cv2.convexHull(path([a, b, b + lean, a + lean])), 65535
            )
        cv2.fillPoly(cover, [path(np.asarray(r) + lean) for r in rings], int(i) + 1)
    np.save(COVER, cover)


def align():
    """Rebuild scene.json after outlines.py."""
    scene = json.loads((TMP / "outlines.json").read_bytes())
    rows = scene["solids"]
    leans = register(rows)
    coverage(rows, leans)
    scene["lean"] = np.round(leans[:, :2], 2).tolist()
    scene["wall"] = walls(rows, leans).tolist()
    (TMP / "scene.json").write_text(json.dumps(scene, separators=(",", ":")))


if __name__ == "__main__":
    import sys

    if "--reuse" not in sys.argv:
        fetch()
    if "--align" in sys.argv:
        align()
    else:
        frozen = json.loads((TMP / "scene.json").read_bytes())
        coverage(frozen["solids"], np.array(frozen["lean"]))
