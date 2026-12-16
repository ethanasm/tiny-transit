"""Copy only the map files read by the app, even on incremental archives."""

import json
import shutil
import sys
from pathlib import Path

source, bundle = map(Path, sys.argv[1:])
if bundle.suffix != ".app" or source.resolve() == (bundle / "lidar").resolve():
    raise SystemExit("Expected a separate iOS app bundle")

manifest = json.loads((source / "manifest.json").read_text())
files = ["manifest.json", "extent.json", "windows.json"]
for mask in ("water", "occlusion"):
    if json.loads((source / f"{mask}.json").read_text())["path"] != f"lidar/{mask}.png":
        raise SystemExit(f"Unexpected LiDAR {mask} mask path")
    files.extend([f"{mask}.json", f"{mask}.png"])

if not manifest["levels"]:
    raise SystemExit("Missing LiDAR tile levels")
for i, level in enumerate(manifest["levels"]):
    if level["path"] != f"lidar/z{i}/{{col}}_{{row}}.jpg" or min(level["cols"], level["rows"]) < 1:
        raise SystemExit(f"Unexpected LiDAR tile layout at level {i}")
    files.extend(f"z{i}/{col}_{row}.jpg" for col in range(level["cols"]) for row in range(level["rows"]))

# All SF has a separate north-up camera, a complete first frame and 512 px
# tiles at 1, 2, 4 and 8 pixels per map unit. Don't package pilot previews.
city = source.parent / "sf"
# Only the sparse detail index is bundled. Fetch larger WebP tiles on demand.
city_files = ["rail.json", "bus.json", "overview.jpg", "detail.json"]
for level in range(4):
    cols = ((1500 << level) + 511) // 512
    rows = ((1080 << level) + 511) // 512
    city_files.extend(f"z{level}/{col}_{row}.jpg" for col in range(cols) for row in range(rows))

assets = ((source, "lidar", files), (city, "sf", city_files))
# Reject missing or redirected assets before replacing a previous build.
for root, folder, paths in assets:
    if root.resolve() == (bundle / folder).resolve():
        raise SystemExit("Expected a separate iOS app bundle")
    for name in paths:
        path = root / name
        if not path.is_file() or path.resolve() != root.resolve() / name:
            raise SystemExit(f"Expected a local map file at {path}")

# Clean out obsolete tiles and development previews left by previous builds.
for folder in (bundle / "map", bundle / "lidar", bundle / "sf"):
    if folder.exists():
        shutil.rmtree(folder)
for root, folder, paths in assets:
    for name in paths:
        destination = bundle / folder / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(root / name, destination)
