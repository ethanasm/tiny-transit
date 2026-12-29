"""Build All SF zooms 0–5 from z6, retaining the dense offshore basemap."""

import argparse
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

import cv2
import numpy as np
from fringe import MARIN_CELLS
from sea import ocean

ROOT = Path(__file__).resolve().parents[2]
SIDE = 1024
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


def reduce_tile(z: int, cell: Cell, levels: dict[int, set[Cell]], src: Path, dst: Path):
    col, row = cell
    w, h = size(z, cell)
    # Where no closer tile exists there is only sea.
    tile = np.empty((h, w, 3), np.uint8)
    tile[:] = np.rint(ocean((np.arange(h) + row * SIDE) / 2**z))[:, None, ::-1]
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
    path = dst / filename(cell)
    if not cv2.imwrite(str(path), tile, [cv2.IMWRITE_WEBP_QUALITY, 82]):
        raise OSError(path)


def base_tile(out: Path, z: int, cell: Cell):
    """The original dense JPEG levels use half the survey tile size."""
    path = out / f"z{z}" / f"{cell[0]}_{cell[1]}.jpg"
    img = cv2.imread(str(path), cv2.IMREAD_COLOR)
    w, h = size(z + 1, cell)
    if img is None or img.shape != (h // 2, w // 2, 3):
        raise ValueError(f"Missing or mis-sized base tile at {path}")
    return img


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


def coarse_levels(out: Path, staging: Path):
    """Reduce the whole of z2 to z1, z0 and the preview the page opens with.

    One picture at every zoom, so nothing changes style as the map zooms in.
    """
    whole = np.empty((1080 << 2, 1500 << 2, 3), np.uint8)
    for row in range(0, len(whole), 512):
        for col in range(0, whole.shape[1], 512):
            cell = col // 512, row // 512
            fresh = (staging / "z2" / f"{cell[0]}_{cell[1]}.jpg").exists()
            whole[row : row + 512, col : col + 512] = base_tile(
                staging if fresh else out, 2, cell
            )
    for z in (1, 0):
        whole = cv2.resize(whole, (1500 << z, 1080 << z), interpolation=cv2.INTER_AREA)
        (staging / f"z{z}").mkdir()
        for row in range(0, len(whole), 512):
            for col in range(0, whole.shape[1], 512):
                tile = whole[row : row + 512, col : col + 512]
                save_jpeg(staging, z, (col // 512, row // 512), tile)
    if not cv2.imwrite(
        str(staging / "overview.jpg"), whole, [cv2.IMWRITE_JPEG_QUALITY, 89]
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
                    pool.submit(reduce_tile, z, cell, levels, src, dst)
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
            coarse_levels(out, staging)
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
