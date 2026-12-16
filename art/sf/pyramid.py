"""Build All SF zooms 0–5 from z6, retaining the dense offshore basemap."""

import argparse
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

import cv2
import numpy as np
from fringe import MARIN_CELLS

ROOT = Path(__file__).resolve().parents[2]
SIDE = 1024
WATER = (197, 188, 137)  # OpenCV BGR for detail.py's RGB sea
Cell = tuple[int, int]


def size(z: int, cell: Cell) -> tuple[int, int]:
    col, row = cell
    return min(SIDE, (1500 << z) - col * SIDE), min(SIDE, (1080 << z) - row * SIDE)


def filename(cell: Cell) -> str:
    return f"{cell[0]}_{cell[1]}.webp"


def coverage(cells_path: Path) -> dict[int, set[Cell]]:
    cells = json.loads(cells_path.read_bytes())
    full = set()
    for col, row in cells:
        if (
            type(col) is not int
            or type(row) is not int
            or min(col, row) < 0
            or min(size(6, (col, row))) <= 0
        ):
            raise ValueError(f"Invalid z6 cell: {(col, row)}")
        full.add((col, row))
    if not full or len(full) != len(cells):
        raise ValueError("Expected a nonempty list of unique z6 cells")
    levels = {6: full}
    for z in (5, 4):
        levels[z] = {(x // 2, y // 2) for x, y in levels[z + 1]}
    return levels


def check_files(folder: Path, cells: set[Cell]):
    expected = {filename(cell) for cell in cells}
    found = {path.name for path in folder.glob("*.webp")}
    if found != expected:
        raise ValueError(
            f"{folder.name} differs from cells.json. Missing {len(expected - found)} "
            f"{sorted(expected - found)[:3]}, extra {len(found - expected)} {sorted(found - expected)[:3]}"
        )


def reduce_tile(
    z: int, cell: Cell, levels: dict[int, set[Cell]], src: Path, dst: Path, out: Path
):
    col, row = cell
    w, h = size(z, cell)
    tile = np.full((h, w, 3), WATER, np.uint8)
    for j in range(2):
        for i in range(2):
            key = (2 * col + i, 2 * row + j)
            if key not in levels[z + 1]:
                continue
            path = src / filename(key)
            img = cv2.imread(str(path), cv2.IMREAD_COLOR)
            width, height = size(z + 1, key)
            if img is None or img.shape != (height, width, 3):
                raise ValueError(f"Expected a {width}x{height} tile at {path}")
            x, y = i * SIDE // 2, j * SIDE // 2
            dw, dh = width // 2, height // 2
            tile[y : y + dh, x : x + dw] = cv2.resize(
                img, (dw, dh), interpolation=cv2.INTER_AREA
            )
    if z == 4:
        if col < 7 and row < 4 and MARIN_CELLS <= levels[6]:
            gate_water(tile, cell)
        else:
            blend_sea(tile, cell, levels[4], base_tile(out, 3, cell))
    path = dst / filename(cell)
    if not cv2.imwrite(str(path), tile, [cv2.IMWRITE_WEBP_QUALITY, 82]):
        raise OSError(path)


def gate_water(tile, cell: Cell):
    """Carry open ocean and waves through the sparse Golden Gate cells."""
    col, row = cell
    h, w = tile.shape[:2]
    b, g, r = cv2.split(tile)
    ocean = (b >= 183) & (g > 170) & (cv2.subtract(b, r) > 48)
    # Match render.shoreline's gradient and wave scale. Draw in world
    # coordinates so the gap between sparse land and bridge tiles vanishes.
    y = (np.arange(h, dtype="f") + row * SIDE)[:, None] / 16
    target = (217, 207, 145) - y * np.float32([24, 39, 49]) / 1080
    sea = np.empty_like(tile)
    sea[:] = target[:, None, :]
    for j in range(row * SIDE // 198, (row + 1) * SIDE // 198 + 1):
        for i in range(col * SIDE // 358 - 1, (col + 1) * SIDE // 358 + 1):
            u = 358 * i - col * SIDE + (j * 137) % 322
            v = 198 * j - row * SIDE
            points = np.int32([[u, v], [u + 22, v - 6], [u + 48, v], [u + 66, v - 4]])
            cv2.polylines(sea, [points], False, (220, 213, 166), 4, cv2.LINE_AA)
    if row == 3:
        x = (np.arange(w, dtype="f") + col * SIDE) / 16
        # Fade towards the Presidio and the existing waterfront artwork.
        width = 12 + 42 * np.clip((448 - x) / 38, 0, 1)
        fade = np.clip((y - 192) / width, 0, 1) * np.clip((x - 320) / 12, 0, 1)
        sea[:] = np.rint(sea + (tile.astype("f") - sea) * fade[..., None])
    cv2.copyTo(sea, ocean.astype("uint8"), tile)


def base_tile(out: Path, z: int, cell: Cell):
    """The original dense JPEG levels use half the survey tile size."""
    path = out / f"z{z}" / f"{cell[0]}_{cell[1]}.jpg"
    img = cv2.imread(str(path), cv2.IMREAD_COLOR)
    w, h = size(z + 1, cell)
    if img is None or img.shape != (h // 2, w // 2, 3):
        raise ValueError(f"Missing or mis-sized base tile at {path}")
    return img


def blend_sea(tile, cell, cells, previous):
    """Taper the flat survey sea into the original ocean near sparse
    boundaries, including diagonal gaps. Never dissolve the shoreline,
    fields or bridges into a second, differently projected drawing."""
    col, row = cell
    h, w = tile.shape[:2]
    y, x = np.ogrid[:h, :w]
    fade = np.zeros((h, w), np.float32)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            neighbor = col + dx, row + dy
            if neighbor in cells or min(neighbor) < 0 or min(size(4, neighbor)) <= 0:
                continue
            u = x if dx < 0 else w - x - 1 if dx > 0 else 0
            v = y if dy < 0 else h - y - 1 if dy > 0 else 0
            np.maximum(fade, 1 - np.sqrt(u * u + v * v) / 192, out=fade)
    if not fade.any():
        return
    old = cv2.resize(previous, (w, h), interpolation=cv2.INTER_LINEAR)
    water = cv2.inRange(tile, (184, 174, 120), (211, 201, 155))
    b, g, r = cv2.split(old)
    overlap = (
        (water > 0) & (b >= 164) & (g >= 148) & (cv2.subtract(b, r) >= 40) & (fade > 0)
    )
    weight = fade[overlap, None]
    tile[overlap] = np.rint(
        tile[overlap] * (1 - weight) + old[overlap] * weight
    ).astype("uint8")


def dense_tiles(out: Path, staging: Path, cell: Cell, covered: set[Cell]):
    """Each z4 WebP has exactly the footprint of one z3 JPEG. Retain
    untouched z2 quadrants when only some of the four children exist."""
    parent = base_tile(out, 2, cell)
    for j in range(2):
        for i in range(2):
            child = 2 * cell[0] + i, 2 * cell[1] + j
            if child not in covered:
                continue
            path = staging / "z4" / filename(child)
            img = cv2.imread(str(path), cv2.IMREAD_COLOR)
            w, h = size(4, child)
            if img is None or img.shape != (h, w, 3):
                raise ValueError(f"Malformed staged tile {path}")
            reduced = cv2.resize(img, (w // 2, h // 2), interpolation=cv2.INTER_AREA)
            save_jpeg(staging, 3, child, reduced)
            x, y = i * 256, j * 256
            parent[y : y + h // 4, x : x + w // 4] = cv2.resize(
                reduced, (w // 4, h // 4), interpolation=cv2.INTER_AREA
            )
    save_jpeg(staging, 2, cell, parent)


def save_jpeg(staging: Path, z: int, cell: Cell, image):
    path = staging / f"z{z}" / f"{cell[0]}_{cell[1]}.jpg"
    if not cv2.imwrite(str(path), image, [cv2.IMWRITE_JPEG_QUALITY, 89]):
        raise OSError(path)


def marin_overview(out: Path, staging: Path):
    """Carry the detailed headlands into both low zooms and the initial preview."""
    # Read 448 x 160 world units, then feather only the outer water into
    # the existing city overview. Keep its full extent and projection.
    region = np.vstack(
        [np.hstack([base_tile(staging, 2, (x, y)) for x in range(4)]) for y in range(2)]
    )[:640, :1792]
    for z in (1, 0):
        w, h = 448 << z, 160 << z
        region = cv2.resize(region, (w, h), interpolation=cv2.INTER_AREA)
        y, x = np.ogrid[:h, :w]
        blend = np.clip(np.minimum(w - x, h - y) / (10 << z), 0, 1)[..., None]
        (staging / f"z{z}").mkdir()
        for col in range(1 + z):
            image = base_tile(out, z, (col, 0))
            window = slice(col * 512, min(w, (col + 1) * 512))
            alpha = blend[:, window]
            dest = image[:h, : alpha.shape[1]]
            dest[:] = np.rint(dest * (1 - alpha) + region[:, window] * alpha)
            save_jpeg(staging, z, (col, 0), image)
    overview = cv2.imread(str(out / "overview.jpg"))
    overview[:h, :w] = np.rint(overview[:h, :w] * (1 - blend) + region * blend)
    if not cv2.imwrite(
        str(staging / "overview.jpg"), overview, [cv2.IMWRITE_JPEG_QUALITY, 89]
    ):
        raise OSError("overview.jpg")


def build(out: Path, cells_path: Path, jobs: int = 8):
    levels = coverage(cells_path)
    check_files(out / "z6", levels[6])
    # Read every child exactly once. A damaged child must fail before either
    # lower zoom or the live index is touched. Stage on the same filesystem.
    with TemporaryDirectory(prefix=".pyramid-", dir=out) as tmp:
        staging = Path(tmp)
        src = out / "z6"
        with ThreadPoolExecutor(max_workers=jobs) as pool:
            for z in (5, 4):
                dst = staging / f"z{z}"
                dst.mkdir()
                tasks = [
                    pool.submit(reduce_tile, z, cell, levels, src, dst, out)
                    for cell in sorted(levels[z])
                ]
                for task in tasks:
                    task.result()
                check_files(dst, levels[z])
                src = dst

            for z in (3, 2):
                (staging / f"z{z}").mkdir()
            parents = {(x // 2, y // 2) for x, y in levels[4]}
            tasks = [
                pool.submit(dense_tiles, out, staging, cell, levels[4])
                for cell in parents
            ]
            for task in tasks:
                task.result()

        index = {
            "levels": [
                {"z": z, "tiles": [f"{x}_{y}" for x, y in sorted(levels[z])]}
                for z in (4, 5, 6)
            ]
        }
        zooms = [5, 4, 3, 2]
        if MARIN_CELLS <= levels[6]:
            marin_overview(out, staging)
            zooms.extend([1, 0])
        for z in zooms:
            dst = out / f"z{z}"
            dst.mkdir(exist_ok=True)
            for path in (staging / dst.name).iterdir():
                path.replace(dst / path.name)
        if (staging / "overview.jpg").exists():
            (staging / "overview.jpg").replace(out / "overview.jpg")
        manifest = staging / "detail.json"
        manifest.write_text(json.dumps(index, separators=(",", ":")) + "\n")
        manifest.replace(out / manifest.name)
    return {z: len(levels[z]) for z in (4, 5, 6)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jobs", type=int, default=8)
    args = parser.parse_args()
    cv2.setNumThreads(1)
    print(build(ROOT / "web/public/sf", ROOT / ".local/coverage/cells.json", args.jobs))
