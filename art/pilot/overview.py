"""Pack the browser's low-resolution fallback from the shipped coarsest tiles."""

import json
from pathlib import Path

import cv2
import numpy as np

WEB = Path(__file__).resolve().parents[2] / "web"


def overview():
    public = WEB / "public"
    manifest = json.loads((public / "lidar/manifest.json").read_text())
    level = manifest["levels"][-1]
    tile_size = manifest["tileSize"]
    width, height = manifest["width"], manifest["height"]
    # Join before downsampling so edge tiles line up with the map bounds.
    coarse = np.empty((round(height * level["scale"]), round(width * level["scale"]), 3), np.uint8)
    for row in range(level["rows"]):
        for col in range(level["cols"]):
            path = public / level["path"].format(col=col, row=row)
            tile = cv2.imread(str(path))
            x, y = col * tile_size, row * tile_size
            dest = coarse[y : y + tile_size, x : x + tile_size]
            if tile is None or dest.shape != tile.shape:
                raise ValueError(f"Missing or incomplete tile {path}")
            dest[:] = tile
    small = cv2.resize(coarse, ((width + 15) // 16, (height + 15) // 16), interpolation=cv2.INTER_AREA)
    folder = WEB / "src/map"
    if not cv2.imwrite(str(folder / "overview.webp"), small, [cv2.IMWRITE_WEBP_QUALITY, 48]):
        raise OSError("Could not encode the map overview")
    geometry = {k: manifest[k] for k in ("width", "height", "origin", "georef")}
    (folder / "overview.json").write_text(json.dumps(geometry, indent=2) + "\n")


if __name__ == "__main__":
    overview()
