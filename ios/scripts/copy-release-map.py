"""Copy only the LiDAR files read by the app, even on incremental archives."""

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

# Reject missing or redirected assets before replacing a previous build.
for name in files:
    path = source / name
    if not path.is_file() or path.resolve() != source.resolve() / name:
        raise SystemExit(f"Expected a local LiDAR file at {path}")

# A prior build can leave an entire Classic tree or development previews behind.
for folder in (bundle / "map", bundle / "lidar"):
    if folder.exists():
        shutil.rmtree(folder)
for name in files:
    destination = bundle / "lidar" / name
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source / name, destination)
