"""Render all corridor levels and masks on the same pixel grid as the app."""

import json
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np

from blocks import BLOCK, HEIGHT, WIDTH, blocks
from city import WATER
from ferry import CLOCK
from illustration import IllustratedScene
from lidar import EXTENT, MAP, OUT, TMP, K
from overview import overview
from scene import FOG

TILE = 512


def save(path, pixels, options=()):
    if not cv2.imwrite(str(path), pixels, options):
        raise OSError(path)


def lift(img, water):
    """Brighten the finished picture for a phone, where the map is seen small.

    `water` is the quarter-size bay mask. The page matches open water and the
    blank ground off the map by exact colour, so both stay put. Paint that is already vivid gains nothing.
    """
    rgb = img.astype("f") / 255
    bright = rgb**0.8
    luma = (bright @ np.float32([0.3, 0.59, 0.11]))[..., None]
    chroma = bright - luma
    vivid = np.ptp(bright, axis=2, keepdims=True)
    bright = (luma + chroma * (1 + 0.7 * np.clip(1 - vivid / 0.4, 0, 1))) * np.float32(
        [1.02, 1, 0.97]
    )
    h, w = img.shape[:2]
    keep = cv2.resize(water, (w, h), interpolation=cv2.INTER_LINEAR)
    keep = (keep.astype("f") / 255)[..., None]
    keep[(img == np.uint8(FOG)).all(axis=2)] = 1
    return np.rint(255 * np.clip(bright * (1 - keep) + rgb * keep, 0, 1)).astype(
        "uint8"
    )


def part(coords):
    x, y = coords
    img, depth, bay, windows = IllustratedScene(x, y).compose()
    img = lift(img, bay)
    # Keep only lossless z0 and the small masks for pyramid construction.
    save(TMP / f"{x}_{y}.png", img[:, :, ::-1], [cv2.IMWRITE_PNG_COMPRESSION, 1])
    np.savez(
        TMP / f"{x}_{y}.npz",
        depth=depth,
        bay=bay,
        windows=np.array(windows, dtype="i").reshape(-1, 6),
    )
    return coords, len(windows)


def metadata():
    manifest = {
        **MAP,
        "note": "Illustrated San Francisco from USGS 3DEP, DataSF, NOAA and USDA aerial surveys. Parallel oblique projection with ground relief flattened.",
    }
    masks = {
        "occlusion": {
            "path": "lidar/occlusion.png",
            "scale": 4,
            "kPxPerMetre": K,
            "units": "metres above ground, 1 per grey level, 0 = open ground, clamped at 255",
            "source": "USGS 3DEP San Francisco 2023, visible surfaces in the illustration",
            "use": "Sample the visible building height at floor(x / 4), floor(y / 4).",
        },
        "water": {
            "path": "lidar/water.png",
            "scale": 4,
            "units": "255 is open water, 0 is land, intermediate values are the shore",
            "use": "Sample at floor(x / 4), floor(y / 4) and divide by 255.",
            "colour": f"RGB{WATER}",
        },
    }
    for name, value in dict(manifest=manifest, extent=EXTENT, **masks).items():
        (OUT / f"{name}.json").write_text(json.dumps(value, indent=2) + "\n")
    occ = np.zeros(((HEIGHT + 3) // 4, (WIDTH + 3) // 4), "uint8")
    water = np.zeros_like(occ)
    lights = [CLOCK]
    for x, y in sorted(blocks()):
        with np.load(TMP / f"{x}_{y}.npz") as f:
            for target, key in [(occ, "depth"), (water, "bay")]:
                dest = target[y // 4 : (y + BLOCK) // 4, x // 4 : (x + BLOCK) // 4]
                dest[:] = f[key][: dest.shape[0], : dest.shape[1]]
            lights.extend(f["windows"].tolist())
    for name, data in [("water", water), ("occlusion", occ)]:
        save(OUT / f"{name}.png", data, [cv2.IMWRITE_PNG_COMPRESSION, 9])
    header = json.dumps({"width": WIDTH, "height": HEIGHT})
    batches = [
        json.dumps(lights[i : i + 12], separators=(",", ":"))[1:-1]
        for i in range(0, len(lights), 12)
    ]
    (OUT / "windows.json").write_text(
        header[:-1] + ', "panes":[\n' + ",\n".join(batches) + "\n]}\n"
    )
    print(
        "panes",
        len(lights),
        "water",
        np.count_nonzero(water),
        "occlusion",
        np.count_nonzero(occ),
    )


def pyramid():
    OUT.mkdir(exist_ok=True)
    for z in range(3):
        (OUT / f"z{z}").mkdir(exist_ok=True)
    live = set(blocks())
    for y in range(0, HEIGHT, BLOCK * 2):
        for x in range(0, WIDTH, BLOCK * 2):
            area = np.full((BLOCK * 2, BLOCK * 2, 3), FOG[::-1], "uint8")
            for dy in (0, BLOCK):
                for dx in (0, BLOCK):
                    if (x + dx, y + dy) in live:
                        area[dy : dy + BLOCK, dx : dx + BLOCK] = cv2.imread(
                            str(TMP / f"{x + dx}_{y + dy}.png")
                        )
            for z in range(3):
                scale = 2**z
                img = (
                    area
                    if not z
                    else cv2.resize(
                        area,
                        None,
                        fx=1 / scale,
                        fy=1 / scale,
                        interpolation=cv2.INTER_AREA,
                    )
                )
                h = min(round(HEIGHT / scale) - y // scale, img.shape[0])
                w = min(round(WIDTH / scale) - x // scale, img.shape[1])
                for j in range(0, h, TILE):
                    for i in range(0, w, TILE):
                        tile = img[j : min(j + TILE, h), i : min(i + TILE, w)]
                        save(
                            OUT
                            / f"z{z}"
                            / f"{(x // scale + i) // TILE}_{(y // scale + j) // TILE}.jpg",
                            tile,
                            [
                                cv2.IMWRITE_JPEG_QUALITY,
                                82,
                                cv2.IMWRITE_JPEG_OPTIMIZE,
                                1,
                            ],
                        )
    metadata()
    overview()


if __name__ == "__main__":
    import sys

    if "--pack" not in sys.argv:
        jobs = blocks()
        print(len(jobs), "blocks")
        with ProcessPoolExecutor(4) as pool:
            for i, item in enumerate(pool.map(part, jobs)):
                print(i, item, flush=True)
    pyramid()
