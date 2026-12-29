"""Align public-domain USDA NAIP aerial surveys with the terrain for color and QA."""

import re
from concurrent.futures import ThreadPoolExecutor
from urllib.request import urlopen

import cv2 as cv
import numpy as np
import rasterio
from geometry import DX, DY, INPUT, NORTH, WEST, H, W, height
from pyproj import Transformer

BASE = "https://coastalimagery.blob.core.windows.net/digitalcoast/CA_NAIP_2022_9868/"
SCALE = 8
CACHE = INPUT / "naip"


def fetch(name):
    path = CACHE / (name + ".npz")
    if path.exists():
        return path
    with rasterio.open(BASE + name + ".tif", overview_level=0) as src:
        if src.crs.to_epsg() != 26910:
            raise ValueError(name)
        rgbn = src.read([1, 2, 3, 4])
        np.savez(path, bands=rgbn, transform=tuple(src.transform)[:6])
        print(name, src.bounds, flush=True)
    return path


def assemble(paths):
    # Undo the same height displacement the vectors use, at pixel centres.
    out = np.zeros((H * SCALE, W * SCALE, 4), np.uint8)
    projection = Transformer.from_crs(4326, 26910, always_xy=True)
    data = [np.load(path) for path in paths]
    surveys = [(r["bands"].transpose(1, 2, 0).copy(), r["transform"]) for r in data]
    for j in range(0, H * SCALE, 128):
        y, x = np.mgrid[j : min(j + 128, H * SCALE), 0 : W * SCALE].astype("f") / SCALE
        v = y
        for _ in range(40):
            v = y + 0.125 * height(x, v)
        e, n = projection.transform(
            WEST + x.astype(float) * DX / W, NORTH - v.astype(float) * DY / H
        )
        strip = out[j : j + len(y)]
        for im, (a, _, c, _, b, f) in surveys:
            lo = max(0, int(np.searchsorted(e[0], c)) - 100)
            hi = min(W * SCALE, int(np.searchsorted(e[0], c + a * im.shape[1])) + 100)
            if hi <= lo or n.min() > f or n.max() < f + b * im.shape[0]:
                continue
            values = cv.remap(
                im,
                ((e[:, lo:hi] - c) / a - 0.5).astype("f"),
                ((n[:, lo:hi] - f) / b - 0.5).astype("f"),
                cv.INTER_LINEAR,
            )
            dst = strip[:, lo:hi]
            cv.copyTo(
                values, (values.any(axis=2) & ~dst.any(axis=2)).astype("uint8"), dst
            )
    np.save(INPUT / "aerial.npy", out)
    print("registered pixels", np.count_nonzero(out[:, :, 0]), flush=True)


if __name__ == "__main__":
    CACHE.mkdir(exist_ok=True)
    index = urlopen(BASE + "index.html").read().decode()
    names = sorted(
        set(
            re.findall(
                r"m_37122(?:12_[ns]e|1[34]_[ns][ew]|20_ne|2[12]_n[ew])_10_060_2022051[89]",
                index,
            )
        )
    )
    print(len(names), flush=True)
    with ThreadPoolExecutor(5) as pool:
        assemble(list(pool.map(fetch, names)))
