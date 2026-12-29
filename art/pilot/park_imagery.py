# /// script
# requires-python = ">=3.12"
# dependencies = ["rasterio==1.5.2"]
# ///
"""Run `uv run park_imagery.py` to fetch a native 25 cm Salesforce Park reference.

The four-band GeoTIFF and the RGB preview share an upper-left pixel origin.
NOAA orthorectified the mosaic against terrain. Elevated objects such as
rooftops can still be displaced from their ground footprints.
"""

import hashlib
import json
from pathlib import Path

import rasterio
from rasterio.enums import ColorInterp
from rasterio.warp import transform_bounds

SOURCE = (
    "https://coastalimagery.blob.core.windows.net/digitalcoast/"
    "SanFranciscoCA_RGBN_2025_10318/552000e4185000n.tif"
)
SHA256_RGBN = "dd712d3bbc8ff1f83f93a8b852b508245a321ab5459cdfeeab72bd09c81eff45"
RECORD = "https://www.fisheries.noaa.gov/inport/item/75476"
BOUNDS = (552640, 4182048, 553664, 4183072)  # west, south, east, north in EPSG:6339
OUT = Path(__file__).resolve().parent / ".local" / "park-imagery"


def main():
    OUT.parent.mkdir(exist_ok=True)
    # HTTP range reads fetch only the blocks covering the park and nearby ramps.
    with (
        rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="3"),
        rasterio.open(SOURCE) as src,
    ):
        if src.crs.to_epsg() != 6339 or src.res != (0.25, 0.25):
            raise ValueError("Unexpected NOAA tile grid")
        window = src.window(*BOUNDS)
        transform = src.window_transform(window)
        data = src.read(window=window)
        if data.shape != (5, 4096, 4096) or src.colorinterp[-1] != ColorInterp.alpha:
            raise ValueError("Expected a full RGB, near infrared and alpha window")
        if not (data[4] == 255).all():
            raise ValueError("NOAA imagery has missing pixels in this window")

    if hashlib.sha256(data[:4]).hexdigest() != SHA256_RGBN:
        raise ValueError(
            "NOAA source pixels changed. Check the imagery and update the digest."
        )
    write_reference(data[:4], transform)


def write_reference(data, transform):
    bands = ("red", "green", "blue", "near infrared")
    with rasterio.open(
        OUT.with_suffix(".tif"),
        "w",
        driver="GTiff",
        dtype="uint8",
        width=data.shape[2],
        height=data.shape[1],
        count=4,
        crs="EPSG:6339",
        transform=transform,
        tiled=True,
        compress="deflate",
        photometric="RGB",
    ) as dst:
        dst.write(data)
        dst.colorinterp = (
            ColorInterp.red,
            ColorInterp.green,
            ColorInterp.blue,
            ColorInterp.nir,
        )
        dst.descriptions = bands
        dst.update_tags(source=SOURCE, metadata_url=RECORD, license="CC0-1.0")

    with rasterio.open(
        OUT.with_suffix(".png"),
        "w",
        driver="PNG",
        dtype="uint8",
        width=data.shape[2],
        height=data.shape[1],
        count=3,
    ) as dst:
        dst.write(data[:3])
    metadata = {
        "source": SOURCE,
        "metadata_url": RECORD,
        "credit": "NOAA National Geodetic Survey, 2025 San Francisco, Oakland and Richmond mosaic",
        "acquired": ["2025-02-05", "2025-02-08"],
        "license": "CC0-1.0",
        "license_url": "https://creativecommons.org/publicdomain/zero/1.0/",
        "crs": "EPSG:6339",
        "bounds": BOUNDS,
        "bounds_lonlat": transform_bounds(6339, 4326, *BOUNDS),
        "pixel_edge_transform_gdal": transform.to_gdal(),
        "bands": bands,
        "sha256_rgbn_band_sequential": SHA256_RGBN,
    }
    OUT.with_suffix(".json").write_text(json.dumps(metadata, indent=2) + "\n")


if __name__ == "__main__":
    main()
