"""Acquire the 2023 USGS EPT nodes for the shared map projection."""

import json
import math
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from fetch import EPT, HERE, cloud, download

PUBLIC = HERE.parents[1] / "web/public"
OUT = PUBLIC / "lidar"
MAP = json.loads((PUBLIC / "map/manifest.json").read_text())
EXTENT = json.loads((PUBLIC / "map/extent.json").read_text())
LAT = MAP["origin"]["lat"]
LON = MAP["origin"]["lon"]
M = np.array(MAP["georef"]).reshape(2, 3)
A = M[:, :2]
B = M[:, 2]
K = 3.918
BOXES = np.asarray(EXTENT["rects"])
TMP = HERE / ".local/full"
TMP.mkdir(parents=True, exist_ok=True)


def local(x, y):
    return (
        (np.degrees(x / 6378137) - LON) * 111320 * math.cos(math.radians(LAT)),
        (np.degrees(np.arctan(np.sinh(y / 6378137))) - LAT) * 110540,
    )


def region(bounds, key):
    d, i, j, k = map(int, key.split("-"))
    span = (bounds[3] - bounds[0]) / 2**d
    h = bounds[2] + k * span
    if h > 360 or h + span < -8:
        return False
    e, n = local(bounds[0] + (i + 0.5) * span, bounds[1] + (j + 0.5) * span)
    x, y = A @ [e, n] + B
    w = span * 3.5 + 250
    r = span * 2.5 + 250
    return np.any(
        (x + w > BOXES[:, 0])
        & (x - w < BOXES[:, 2])
        & (y + r > BOXES[:, 1])
        & (y - r - K * min(335, max(0, h + span)) < BOXES[:, 3])
    )


def keys(depth):
    bounds = json.loads(download(f"{EPT}/ept.json", "ept.json").read_bytes())["bounds"]
    stack = ["0-0-0-0"]
    result = []
    while stack:
        path = f"ept-hierarchy/{stack.pop()}.json"
        for key, count in json.loads(
            download(f"{EPT}/{path}", path).read_bytes()
        ).items():
            if int(key.split("-")[0]) > depth or not region(bounds, key):
                continue
            if count < 0:
                stack.append(key)
            elif count:
                result.append(key)
    return sorted(result)


if __name__ == "__main__":
    ids = keys(8)
    print(len(ids), "nodes")
    (TMP / "keys.json").write_text(json.dumps(ids))
    with ThreadPoolExecutor(5) as pool:
        for i, path in enumerate(pool.map(cloud, ids)):
            if i % 50 == 0:
                print(i, path.name)
