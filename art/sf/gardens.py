"""Use the near-infrared channel to distinguish gardens and tree stands from paving."""

from functools import lru_cache

import cv2 as cv
import numpy as np
from geometry import INPUT

STRIDE = 8


@lru_cache(maxsize=1)
def survey():
    return np.load(INPUT / "aerial.npy", mmap_mode="r")


def roof_color(u, v):
    x, y = round(u / STRIDE), round(v / STRIDE)
    arr = survey()
    if not (0 <= x < arr.shape[1] and 0 <= y < arr.shape[0]):
        return None
    r, g, b, n = map(int, arr[y, x])
    return (
        (
            255 if n - r > 0.18 * (n + r + 16) else 0,
            (r, g, b),
            0.21 * r + 0.72 * g + 0.07 * b,
        )
        if n
        else None
    )


def gardens(block):
    img = block.image
    size = len(img)
    src = survey()
    x, y = block.x // STRIDE, block.y // STRIDE
    n = size // STRIDE
    sample = src[
        np.clip(np.arange(y, y + n), 0, len(src) - 1)[:, None],
        np.clip(np.arange(x, x + n), 0, src.shape[1] - 1),
    ].astype("f")
    red, g, _b, nir = cv.split(sample)
    # Fractional vegetation on a softened grid. Tree crowns are generally
    # darker than grass. Retain clearings in contiguous stands of woodland.
    valid = nir > 1
    diff = (nir - red) / (nir + red + 16)
    cover = cv.GaussianBlur(np.clip((diff - 0.049) * 6.4, 0, 1), (5, 5), 0.95)
    # Smooth, uniformly bright fairways and lawns have very little local
    # contrast. Woodland can have equally strong NIR but contains dark crowns.
    variance = np.maximum(0, cv.blur(g * g, (7, 7)) - cv.blur(g, (7, 7)) ** 2)
    shade = np.clip((131 - g) / 48, 0, 1)
    texture = np.clip((np.sqrt(variance) - 5) / 19, 0, 1)
    dark = cv.GaussianBlur(shade * (0.38 + 0.62 * texture), (5, 5), 0.85)
    mask = np.clip(cover * 255, 0, 255).astype("uint8")
    green = cv.resize(mask, (size, size))
    land = block.water == 0
    parks = (block.lawn > 0) & land
    canvas = (green > 73) & land
    if (
        (block.x > 55500 and block.y > 61000)
        or (block.x > 66600 and block.y > 43800)
        or block.y < 11000
    ):
        from fringe import materials

        materials(block, sample)
    yards(block)
    img[parks] = (194, 198, 138)
    dry = cv.resize(cv.GaussianBlur(diff, (7, 7), 1.5), (size, size))
    img[parks & (dry < 0.02)] = (209, 196, 149)
    img[parks & (dry < -0.032)] = (213, 202, 169)
    for k, color in (
        (73, (173, 194, 119)),
        (140, (145, 180, 97)),
        (204, (124, 165, 86)),
    ):
        idx = (green > k) & land
        img[idx] = color
    block.lawn[canvas] = 255
    block.density = np.minimum(1, cover * (0.04 + 1.32 * dark))
    # Fairways and flat lawns have low texture and no dense canopy.
    block.density[(texture < 0.28) & (g > 100)] *= 0.06
    block.density[~valid] = 0.22
    # Keep inferred trees clear of rooftops. Building geometry is at ground level.
    for p, *_ in block.records("building"):
        cv.fillPoly(block.reserved, [p], 255)


def grove(block):
    for j in range(block.y // 31, (block.y + len(block.image)) // 31):
        for i in range(block.x // 35, (block.x + len(block.image)) // 35):
            n = ((i * 73856093) ^ (j * 19349663)) * 83492791 % 2147483647
            x = 35 * i - block.x + n % 29
            y = 31 * j - block.y + (n // 103) % 25
            if x < 0 or y < 0 or not block.lawn[y, x] or block.reserved[y, x]:
                continue
            density = block.density[y // 8, x // 8]
            if n % 1000 < density * 965:
                block.trees.append((x, y, min(25, int(8 + 12 * density + n % 8))))


def yards(block):
    # Small individual lots are visible even through gaps between row houses.
    # The parcel edges are measured. Paving, beds and fence styles are illustrative.
    for (p,) in block.records("yard"):
        center = (p + block.origin).mean(axis=0).astype(int)
        seed = (center[0] * 127 + center[1] * 547) % 9973
        tone = (
            (212, 197, 168),
            (208, 193, 173),
            (196, 187, 167),
            (220, 200, 172),
            (190, 190, 148),
        )[seed % 5]
        cv.fillPoly(block.image, [p], tone, cv.LINE_AA)

        def quad(u, v, du, dv, p=p):
            def mix(a, b):
                return (p[0] * (1 - a) + p[1] * a) * (1 - b) + (
                    p[3] * (1 - a) + p[2] * a
                ) * b

            return np.rint(
                [mix(u, v), mix(u + du, v), mix(u + du, v + dv), mix(u, v + dv)]
            ).astype("i")

        # A run of fence boards, a thin shadow and a sunlit top.
        cv.polylines(block.image, [p + [1, 2]], True, (151, 132, 106), 2, cv.LINE_AA)
        cv.polylines(block.image, [p], True, (249, 230, 195), 1, cv.LINE_AA)
        for end in (0.06, 0.70):
            if seed % 7 in (0, 1):
                continue
            rect = quad(0.13 if seed % 2 else 0.29, end, 0.58, 0.22)
            cv.fillPoly(
                block.image,
                [rect],
                (190, 180, 149) if seed % 3 else (164, 185, 112),
                cv.LINE_AA,
            )
            cv.polylines(block.image, [rect], True, (145, 142, 110), 1, cv.LINE_AA)
