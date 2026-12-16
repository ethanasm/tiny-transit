"""Prepare building polygons once, projecting their vertices onto the terrain."""

import json

import numpy as np
from geometry import INPUT, project


def prepare():
    paths = []
    levels = []
    with (INPUT / "buildings.json").open() as f:
        # Socrata streams one record per line. Discard the survey statistics.
        for raw in f:
            line = raw.strip().lstrip("[,").rstrip("]")
            if not line:
                continue
            b = json.loads(line)
            if "shape" not in b:
                continue
            for rings in b["shape"]["coordinates"]:
                paths.append(rings[0])
                levels.append(float(b.get("hgt_median_m", 7)))
    xy = project(np.vstack(paths)).astype("f")
    ends = np.cumsum([len(p) for p in paths])
    np.savez(INPUT / "footprints.npz", points=xy, ends=ends, levels=levels)
    print(len(levels), "footprints")


if __name__ == "__main__":
    prepare()
