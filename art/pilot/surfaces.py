"""Surfaces taken from the aerial survey: roofs, lots, wall colours and trees."""

import json
from functools import lru_cache

import cv2
import numpy as np

import aerial
from aerial import CELL, HIGH, INVERSE, LOW, tone
from lidar import TMP, B, K


@lru_cache(maxsize=1)
def scene():
    data = json.loads((TMP / "scene.json").read_bytes())
    top = np.zeros(65536, "f")
    top[1 : len(data["solids"]) + 1] = [s[1] for s in data["solids"]]
    top[65535] = -99
    canopy = np.array(data["canopy"])
    wall, tower = np.array(data["wall"], "f"), np.array(data["tower"])
    # The photograph may only show the wall of a lower or higher level.
    for i in np.flatnonzero(wall[:, 3]):
        if not wall[tower[i], 3]:
            wall[tower[i]] = wall[i]
    return {
        "lean": np.array(data["lean"], "f"),
        "wall": wall,
        "tower": tower,
        "looks": data["looks"],
        "top": top,
        "canopy": canopy,
    }


@lru_cache(maxsize=1)
def cover():
    return np.load(aerial.COVER, mmap_mode="r")


def view(x, y, w, h, s, z=0, lean=(0, 0)):
    """Photograph and visible solid for a pixel window at one height.

    x and y are map pixels, w and h output pixels at s samples per map pixel.
    """
    # Output pixel to local metres to photo pixel. Both steps are affine.
    corner = np.float32([[0, 0], [w, 0], [0, h]])
    ground = (corner + 0.5) / s + [x, y + K * z] - B
    spot = (ground @ INVERSE.T + lean - [LOW[0], HIGH[1]]) / [CELL, -CELL] - 0.5
    x0, y0 = np.floor(spot.min(axis=0)).astype(int) - 3
    far = spot[1] + spot[2] - spot[0]
    x0 = min(x0, int(far[0]) - 3)
    y0 = min(y0, int(far[1]) - 3)
    x1, y1 = np.ceil(np.maximum(spot.max(axis=0), far)).astype(int) + 4
    x0, y0 = max(0, x0 // 2 * 2), max(0, y0 // 2 * 2)
    x1, y1 = min(aerial.WIDTH, x1), min(aerial.HEIGHT, y1)
    if x1 - x0 < 2 or y1 - y0 < 2:
        return np.zeros((h, w, 3), "uint8"), np.full((h, w), 65535, "uint16")
    matrix = cv2.getAffineTransform(corner, np.float32(spot - [x0, y0]))
    flags = cv2.WARP_INVERSE_MAP
    border = cv2.BORDER_REPLICATE
    rgb = cv2.warpAffine(
        np.array(aerial.photo()[y0:y1, x0:x1]),
        matrix,
        (w, h),
        flags=flags | cv2.INTER_CUBIC,
        borderMode=border,
    )
    half = np.array(cover()[y0 // 2 : (y1 + 1) // 2, x0 // 2 : (x1 + 1) // 2])
    matrix = cv2.getAffineTransform(corner, np.float32((spot - [x0, y0]) / 2 - 0.25))
    seen = cv2.warpAffine(
        half, matrix, (w, h), flags=flags | cv2.INTER_NEAREST, borderMode=border
    )
    return rgb, seen


def spread(rgb, good, size):
    """Fill gaps with the surrounding colour."""
    weight = good.astype("f")
    k = max(1, round(size / 8))
    small = (max(1, rgb.shape[1] // k), max(1, rgb.shape[0] // k))
    a = cv2.resize(
        rgb.astype("f") * weight[..., None], small, interpolation=cv2.INTER_AREA
    )
    b = cv2.resize(weight, small, interpolation=cv2.INTER_AREA)
    a = cv2.GaussianBlur(a, (0, 0), size / k)
    b = cv2.GaussianBlur(b, (0, 0), size / k)
    out = (rgb.shape[1], rgb.shape[0])
    return cv2.resize(a, out), cv2.resize(b, out)


def noise(x, y, w, h, s, seed=0):
    """Repeatable fine grain, fixed to map pixels so tiles join."""
    grid = grain(seed)
    n = len(grid)
    rows = np.arange(h) + y * s
    cols = np.arange(w) + x * s
    return grid[np.ix_(rows % n, cols % n)]


@lru_cache(maxsize=4)
def grain(seed):
    rng = np.random.default_rng(seed)
    n = 1024
    out = np.zeros((n, n), "f")
    for sigma, amount in [(0.9, 0.5), (4, 0.3), (17, 0.5)]:
        a = np.tile(rng.normal(size=(n, n)).astype("f"), (3, 3))
        a = cv2.GaussianBlur(a, (0, 0), sigma)[n : 2 * n, n : 2 * n]
        out += amount * a / a.std()
    return out


@lru_cache(maxsize=1)
def crowns():
    """A set of leafy crowns, lit from the upper left. RGBA-like floats."""
    result = []
    size = 96
    for i in range(18):
        rng = np.random.default_rng(900 + i)
        light = np.zeros((size, size), "f")
        mask = np.zeros((size, size), "f")
        # Clumps sit on a dome. Draw the far and low ones first.
        clumps = []
        for _ in range(70):
            a, r = rng.uniform(0, 2 * np.pi), np.sqrt(rng.uniform(0, 1))
            u, v = r * np.cos(a), r * np.sin(a)
            up = np.sqrt(1 - r * r)
            shine = 0.5 * up - 0.42 * u - 0.5 * v + rng.normal() * 0.1
            clumps.append((up + rng.normal() * 0.1, u, v, shine))
        wobble = rng.uniform(0.82, 1.06, 9)
        for up, u, v, shine in sorted(clumps):
            a = (np.arctan2(v, u) + np.pi) / (2 * np.pi) * 9
            reach = wobble[int(a) % 9] * 0.33 * size
            c = (round(size / 2 + u * reach), round(size / 2 + v * reach * 0.92))
            r = round(size * rng.uniform(0.055, 0.105))
            cv2.circle(light, c, r, float(0.74 + 0.34 * shine), -1, cv2.LINE_AA)
            cv2.circle(
                light,
                (c[0] - r // 3, c[1] - r // 3),
                max(1, r // 2),
                float(0.84 + 0.37 * shine),
                -1,
                cv2.LINE_AA,
            )
            cv2.circle(mask, c, r, 1.0, -1, cv2.LINE_AA)
        leaves = cv2.GaussianBlur(rng.normal(size=light.shape).astype("f"), (0, 0), 1.0)
        light = cv2.GaussianBlur(light, (0, 0), 0.8) + 0.09 * leaves / leaves.std()
        # Leaf gaps soften the silhouette.
        edge = cv2.GaussianBlur(mask, (0, 0), 2.4)
        mask = mask * np.clip((edge - 0.42 + 0.1 * leaves / leaves.std()) * 6, 0, 1)
        result.append((light, mask))
    return result


GREENS = np.array(
    [
        [80, 95, 62],
        [90, 103, 68],
        [70, 88, 64],
        [98, 106, 72],
        [78, 91, 72],
        [108, 104, 76],
    ],
    "f",
)


def crown(diameter, rng):
    """One natural tree crown as (rgb, alpha) of about this many pixels."""
    light, mask = crowns()[rng.integers(18)]
    if rng.random() < 0.5:
        light, mask = light.T, mask.T
    n = max(4, round(diameter * 1.18))
    how = cv2.INTER_AREA if n < 96 else cv2.INTER_CUBIC
    light = cv2.resize(light, (n, n), interpolation=how)
    mask = cv2.resize(mask, (n, n), interpolation=how).clip(0, 1)
    green = GREENS[rng.integers(6)] * rng.uniform(0.9, 1.12)
    return np.clip(light[..., None] * green * 1.12, 0, 255), mask


def grade(img):
    """Bring the hand-drawn landmarks into the survey's colour range."""
    rgb = img.astype("f")
    luma = (rgb @ np.float32([0.3, 0.59, 0.11]))[..., None]
    rgb = luma + 0.62 * (rgb - luma)
    return np.clip(18 + rgb * np.float32([0.84, 0.835, 0.815]), 1, 255).astype("uint8")


__all__ = ["crown", "grade", "noise", "scene", "spread", "tone", "view"]
