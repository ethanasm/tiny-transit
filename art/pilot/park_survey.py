# /// script
# requires-python = ">=3.12"
# dependencies = ["rasterio==1.5.2", "numpy==2.5.5"]
# ///
"""Extract a small planting guide from the 2025 NOAA red and infrared layers."""

import hashlib
import json
from pathlib import Path

import numpy as np
import rasterio

HERE = Path(__file__).resolve().parent
# Affine fit from the map's ground grid to EPSG:6339 crop pixel edges.
# Unprojecting 2,048 x 3,072 map pixels to WGS84 and projecting to UTM
# gives <0.03 source pixel residual over this scene.
GRID = np.array(
    [
        [-0.464990405, 0.656324337, -7997.49127],
        [-0.462499199, -0.655069761, 19746.73885],
    ]
)


def coverage(red, infrared):
    # Register the roof perimeter, displaced 30 map pixels from the survey
    # footprint in the aerial. Avoid using any displaced towers as ground control.
    y, x = np.mgrid[20150:22070, 8465:8785]
    u, v = [np.floor(a * x + b * y + c).astype(int) for a, b, c in GRID]
    r, ir = red[v, u].astype(float), infrared[v, u].astype(float)
    # Suppress false positives in dark shadows. Store vegetation fraction in
    # 16 x 12 map pixel cells, about 2.7 m square, quantized to ten levels.
    leaves = (ir - r) > 0.18 * (ir + r + 16)
    f = leaves.reshape(160, 12, 20, 16).mean(axis=(1, 3))
    return ["".join(map(str, row)) for row in np.rint(9 * f).astype(int)]


if __name__ == "__main__":
    path = HERE / ".local/park-imagery.tif"
    with rasterio.open(path) as src:
        rgbn = src.read()
    sha = hashlib.sha256(rgbn).hexdigest()
    if (
        sha
        != json.loads(path.with_suffix(".json").read_text())[
            "sha256_rgbn_band_sequential"
        ]
    ):
        raise ValueError("Mismatched NOAA crop and metadata")
    doc = {"sha256": sha, "coverage": coverage(rgbn[0], rgbn[3])}
    (HERE / "park-survey.json").write_text(json.dumps(doc, indent=2) + "\n")
