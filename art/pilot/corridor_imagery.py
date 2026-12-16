# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "rasterio==1.5.2", "pyproj==3.8.0"]
# ///
"""Rebuild corridor-imagery.npz with `uv run corridor_imagery.py`.

NOAA NGS February 2025 RGB + near infrared (CC0)
https://www.fisheries.noaa.gov/inport/item/75476
USDA-FSA Aerial Photography Field Office, California NAIP May 18, 2022
(public domain), only where the NOAA coastal survey ends near Castro
https://www.fisheries.noaa.gov/inport/item/70527

Sample the ground plane. Buildings can displace roof pixels in aerial
photographs. Brightness reflects both lighting and surface material.
"""

import hashlib
import json
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.windows import from_bounds

HERE = Path(__file__).resolve().parent
MAP = HERE.parents[1] / "web/public/lidar"
BASE = "https://coastalimagery.blob.core.windows.net/digitalcoast/"
NOAA = "SanFranciscoCA_RGBN_2025_10318/"
NAIP = "CA_NAIP_2022_9868/"
STEP = 8
SHA256 = "51b730306ffac14e4f3e8875899f31da35f0ac5a3e672cf6686e43e06ab1f730"

# Bounding boxes include the map extent and the overlap between neighboring
# tiles. Reading native overviews avoids downloading the 25 cm originals.
NGS_TILES = {
    "549000e4182000n": (549150, 4179050, 552005, 4182005),
    "549000e4185000n": (551500, 4181995, 552005, 4182500),
    "552000e4182000n": (551995, 4180800, 554500, 4182005),
    "552000e4185000n": (551995, 4181995, 554800, 4183950),
}
NAIP_TILES = {
    "m_3712213_se_10_060_20220518": (549312, 4179050, 550575, 4180700),
    "m_3712213_sw_10_060_20220518": (549150, 4179050, 549350, 4180700),
}


def rasters():
    """Read 1 m NGS overviews and 1.2 m NAIP overviews in that order."""
    for dataset, tiles, level, epsg in [
        (NOAA, NGS_TILES, 1, 6339),
        (NAIP, NAIP_TILES, 0, 26910),
    ]:
        for name, bounds in tiles.items():
            with rasterio.open(
                BASE + dataset + name + ".tif", overview_level=level
            ) as src:
                if src.crs.to_epsg() != epsg:
                    raise ValueError(f"Unexpected coordinate system for {name}")
                window = (
                    from_bounds(*bounds, src.transform).round_offsets().round_lengths()
                )
                yield epsg, src.window_transform(window), src.read(window=window)


def footprint(manifest):
    shape = tuple((manifest[k] + STEP - 1) // STEP for k in ("height", "width"))
    inside = np.zeros(shape, bool)
    for x0, y0, x1, y1 in json.loads((MAP / "extent.json").read_text())["rects"]:
        inside[
            y0 // STEP : (y1 + STEP - 1) // STEP, x0 // STEP : (x1 + STEP - 1) // STEP
        ] = True
    return inside


def sample(manifest, inside, sources):
    """Average the four quadrant centers, ignoring gaps and transparent areas."""
    origin = manifest["origin"]
    grid = np.array(manifest["georef"]).reshape(2, 3)
    inv = np.linalg.inv(grid[:, :2])
    projection = {
        epsg: Transformer.from_crs(4326, epsg, always_xy=True) for epsg in (6339, 26910)
    }
    y, x = np.nonzero(inside)
    # Columns hold R, G, B sums and counts of plant, NAIP and valid samples.
    totals = np.zeros((len(x), 6), np.uint16)
    for start in range(0, len(x), 100_000):
        block = slice(start, start + 100_000)
        for dx, dy in ((2, 2), (6, 2), (2, 6), (6, 6)):
            offsets = (
                np.array([x[block] * STEP + dx, y[block] * STEP + dy])
                - grid[:, 2, None]
            )
            e, n = inv @ offsets
            lon = origin["lon"] + e / (111320 * np.cos(np.deg2rad(origin["lat"])))
            lat = origin["lat"] + n / 110540
            accumulate(totals[block], lon, lat, projection, sources)
    return totals


def accumulate(totals, lon, lat, projection, sources):
    """Use the first valid image at each point, then mark it covered."""
    active = np.ones_like(lon, bool)
    previous = None
    for epsg, transform, data in sources:
        naip = epsg == 26910
        if epsg != previous:
            east, north = projection[epsg].transform(lon, lat)
            previous = epsg
        col = np.floor((east - transform.c) / transform.a).astype(int)
        row = np.floor((north - transform.f) / transform.e).astype(int)
        indices = np.flatnonzero(
            active
            & (row >= 0)
            & (row < data.shape[1])
            & (col >= 0)
            & (col < data.shape[2])
        )
        if not len(indices):
            continue
        values = data[:, row[indices], col[indices]].astype(np.int16)
        keep = np.any(values != 0, axis=0) if naip else values[4] >= 128
        indices = indices[keep]
        r, g, b, ir = values[:4, keep]
        leaves = (ir - r) > 0.18 * (ir + r + 16)

        totals[indices, :3] += np.stack((r, g, b), axis=1).astype(np.uint16)
        totals[indices, 3] += leaves
        totals[indices, 4] += naip
        totals[indices, 5] += 1
        active[indices] = False
        if not active.any():
            break


def encode(inside, totals):
    # Quantize the color guide to 4 bits per channel and light to 16 steps.
    count = np.maximum(totals[:, 5], 1)
    color = totals[:, :3] / count[:, None]
    light = color @ [0.2126, 0.7152, 0.0722]

    def grid(values):
        dst = np.zeros((*inside.shape, *values.shape[1:]), values.dtype)
        dst[inside] = values
        return dst

    return {
        "step": STEP,
        "valid": grid(totals[:, 5] > 0),
        "naip": grid(totals[:, 4] > 0),
        "plants": grid(np.rint(255 * totals[:, 3] / count).astype("uint8")),
        "rgb": grid((np.rint(color / 17) * 17).astype("uint8")),
        "light": grid((np.rint(light / 17) * 17).astype("uint8")),
    }


def main():
    manifest = json.loads((MAP / "manifest.json").read_text())
    inside = footprint(manifest)
    with rasterio.Env(
        GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="3"
    ):
        sources = list(rasters())
    digest = hashlib.sha256()
    for _, _, data in sources:
        digest.update(data)
    if digest.hexdigest() != SHA256:
        raise ValueError(
            "Source imagery changed. Verify the input tiles before refreshing SHA256."
        )
    arrays = encode(inside, sample(manifest, inside, sources))
    print(
        "Drawn, valid and NAIP cells:",
        inside.sum(),
        arrays["valid"].sum(),
        arrays["naip"].sum(),
    )
    if not np.array_equal(arrays["valid"], inside):
        raise ValueError("Missing imagery in the map extent")
    np.savez_compressed(HERE / "corridor-imagery.npz", **arrays)


if __name__ == "__main__":
    main()
