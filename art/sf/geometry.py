"""North-up drawing coordinates shared by the relief, stops and vehicle projection."""

import json
from pathlib import Path

import cv2
import numpy as np
from scipy.ndimage import gaussian_filter, map_coordinates

ROOT = Path(__file__).resolve().parents[2]
INPUT = ROOT / ".local/coverage"
OUT = ROOT / "web/public/sf"
OUT.mkdir(parents=True, exist_ok=True)
W, H = 1500, 1080
WEST, NORTH = -122.526, 37.840
DX, DY = 0.186, 0.141


def elevations():
    # Terrarium z12 in metres, clipped at sea level before smoothing.
    raw = np.vstack(
        [
            np.hstack(
                [
                    cv2.imread(str(INPUT / f"{x}-{y}.png"))[:, :, ::-1]
                    for x in range(653, 657)
                ]
            )
            for y in range(1582, 1585)
        ]
    ).astype("f")
    dem = gaussian_filter(
        np.maximum(0, raw[:, :, 0] * 256 + raw[:, :, 1] + raw[:, :, 2] / 256 - 32768),
        1.05,
    )
    lon, lat = np.meshgrid(
        np.linspace(WEST, WEST + DX, 321), np.linspace(NORTH, NORTH - DY, 241)
    )
    u = ((lon + 180) / 360 * 4096 - 653) * 256 - 0.5
    v = (
        (1 - np.arcsinh(np.tan(np.deg2rad(lat))) / np.pi) / 2 * 4096 - 1582
    ) * 256 - 0.5
    return map_coordinates(dem, [v, u], order=1).round().astype("int16")


DEM = elevations()


def height(x, y):
    return map_coordinates(
        DEM,
        [y * (DEM.shape[0] - 1) / H, x * (DEM.shape[1] - 1) / W],
        order=1,
        output=np.float32,
        mode="nearest",
    )


def project(coords):
    xy = np.asarray(coords)
    x = (xy[:, 0] - WEST) * W / DX
    y = (NORTH - xy[:, 1]) * H / DY
    return np.column_stack((x, y - 0.125 * height(x, y)))


if __name__ == "__main__":
    path = ROOT / "worker/src/sf-elevation.json"
    path.write_text(
        json.dumps(
            {
                "cols": DEM.shape[1],
                "rows": DEM.shape[0],
                "values": DEM.ravel().tolist(),
            },
            separators=(",", ":"),
        )
        + "\n"
    )
