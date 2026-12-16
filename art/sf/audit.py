"""Compare the full rendered grid to the terrain-registered USDA aerial survey.

The scores identify places to inspect, not an absolute measure of accuracy.
Roof displacement and shadows make direct per-pixel comparisons unreliable.
"""

import argparse
import csv
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2 as cv
import numpy as np
from geometry import INPUT, OUT

cv.setNumThreads(1)


def check(tile, reference):
    x, y = map(int, tile.stem.split("_"))
    art = cv.imread(str(tile))
    if art is None:
        raise ValueError(tile)
    w, h = art.shape[1] // 8, art.shape[0] // 8
    air = reference[128 * y : 128 * y + h, 128 * x : 128 * x + w]
    b, g, r = cv.split(cv.resize(art, (w, h), interpolation=cv.INTER_AREA).astype("f"))
    red, _, _, nir = cv.split(air.astype("f"))
    valid = (nir > 1) & (red > 1)
    green = (nir - red > 0.125 * (nir + red + 16)) & valid
    plants = (g > r + 3) & (g > b + 15)
    # Identify blocks of tan paving with very few visible features.
    flat = (r - g > 6) & (g - b > 12) & (r > 180) & (r < 248) & (b < 208)
    flat &= cv.absdiff(g, cv.blur(g, (5, 5))) < 4
    blank = cv.morphologyEx(
        flat.astype("uint8"), cv.MORPH_OPEN, np.ones((5, 5), "uint8")
    )
    smooth = cv.GaussianBlur(g, (5, 5), 0)
    edges = np.abs(g - smooth) > 6
    return (
        tile.stem,
        valid.mean(),
        green.mean(),
        plants.mean(),
        blank.mean(),
        edges.mean(),
    )


def audit(src, ref, out):
    tiles = sorted(src.glob("*.webp"))
    if not tiles:
        raise ValueError(src)
    air = np.load(ref, mmap_mode="r")
    with ThreadPoolExecutor(8) as pool:
        rows = list(pool.map(lambda path: check(path, air), tiles))
    with out.open("w") as f:
        writer = csv.writer(f)
        writer.writerow(
            [
                "tile",
                "survey",
                "green_reference",
                "green_render",
                "flat_paving",
                "edges",
            ]
        )
        writer.writerows(rows)
    print(
        len(rows),
        "cells,",
        len([r for r in rows if r[1] > 0.90]),
        "with over 90% reference coverage",
    )
    for field, score in [
        ("flat paving", lambda r: r[4]),
        ("green deficit", lambda r: r[2] - r[3]),
        ("green excess", lambda r: r[3] - r[2]),
    ]:
        print(
            field,
            [
                (r[0], round(float(score(r)), 2))
                for r in sorted(
                    (r for r in rows if r[1] > 0.9), key=score, reverse=True
                )[:10]
            ],
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tiles", type=Path, default=OUT / "z6")
    parser.add_argument("--csv", type=Path, default=INPUT / "audit.csv")
    args = parser.parse_args()
    audit(args.tiles, INPUT / "aerial.npy", args.csv)
