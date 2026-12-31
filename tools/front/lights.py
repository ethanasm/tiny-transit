"""Makes what the website's front page draws: the dark city, and the vehicles that cross it as lights.

    python3 tools/front/lights.py      needs numpy, scipy and Pillow

Reads the All SF map's art and lines and the recorded demo in web/public, and writes
web/public/front/city.webp and web/public/front/lights.json. Run it again after changing the
recording, then set the number in the headline of closed.html and open.html to the one it prints.

lights.json: "paths" are lines as x, y, x, y in tenths of a map unit (1500 x 1080 for the whole map),
"lines" names each path's line, and each of "vehicles" is [kind, path, start, step, step, ...]: how far
along its path it was, every 15 seconds, in tenths of a unit. `kind` is a place in KINDS.
"""
import bisect
import collections
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

PUBLIC = Path(__file__).resolve().parents[2] / "web/public"
KINDS = ["metro", "bart", "train", "cable", "f", "bus"]
EVERY = 15
TOO_FAR = 6  # map units (60 m) from its line on average: not on it


def nearest(path, along, x, y, low=-math.inf, high=math.inf):
    """How far (x, y) is from a line, and where along it, looking only between two distances along it."""
    best = (math.inf, 0.0)
    for i, ((ax, ay), (bx, by)) in enumerate(zip(path, path[1:])):
        if along[i + 1] < low or along[i] > high:
            continue
        dx, dy = bx - ax, by - ay
        length = dx * dx + dy * dy
        t = 0 if length == 0 else max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / length))
        off = math.dist((x, y), (ax + t * dx, ay + t * dy))
        if off < best[0]:
            best = (off, along[i] + t * (along[i + 1] - along[i]))
    return best


def lights():
    frames = json.loads((PUBLIC / "demo/sf.json").read_text())["frames"]
    seen, about = collections.defaultdict(list), {}
    for frame in frames:
        for v in frame["changed"]:
            about[v["id"]] = v
            for fix in (v.get("previous"), v):
                if fix and (not seen[v["id"]] or fix["time"] > seen[v["id"]][-1][0]):
                    seen[v["id"]].append((fix["time"], fix["x"], fix["y"]))
    lines = collections.defaultdict(list)
    for name in ("rail", "bus"):
        for route in json.loads((PUBLIC / f"sf/{name}.json").read_text())["routes"]:
            for path in route["paths"]:
                along = [0.0]
                for a, b in zip(path, path[1:]):
                    along.append(along[-1] + math.dist(a, b))
                lines[route["line"]].append((path, along, route.get("mode", "bus")))

    used, paths, names, vehicles = {}, [], [], []
    for vid, fixes in seen.items():
        line = about[vid]["line"]
        best = None
        for k, (path, along, mode) in enumerate(lines.get(line, []) if len(fixes) > 1 else []):
            off, start = nearest(path, along, *fixes[0][1:])
            at = [start]
            for (t0, *_), (t, x, y) in zip(fixes, fixes[1:]):
                reach = max(4, (t - t0) * (3.2 if mode in ("bart", "train") else 2))
                e, s = nearest(path, along, x, y, at[-1] - 1, at[-1] + reach)
                off += e
                at.append(max(s, at[-1]))
            off /= len(fixes)
            if off <= TOO_FAR and (best is None or off < best[0]):
                best = (off, k, at, mode, path)
        if best is None:
            continue
        _, k, at, mode, path = best
        times = [t - fixes[0][0] for t, *_ in fixes]

        def where(t):
            i = min(len(times) - 2, bisect.bisect_right(times, t) - 1)
            return at[i] + (at[i + 1] - at[i]) * (t - times[i]) / max(1, times[i + 1] - times[i])

        # Averaged over up to 90 seconds, so a light glides instead of jumping from report to report.
        out = []
        for t in range(0, times[-1] + 1, EVERY):
            w = min(45, t, times[-1] - t)
            out.append(sum(where(t + w * j / 6) for j in range(-6, 7)) / 13)
        if len(out) < 8 or out[-1] - out[0] <= 4:
            continue
        if (line, k) not in used:
            used[line, k] = len(paths)
            paths.append([round(q * 10) for point in path for q in point])
            names.append(line)
        tenths = [round(s * 10) for s in out]
        vehicles.append([KINDS.index(mode), used[line, k], tenths[0]] + [b - a for a, b in zip(tenths, tenths[1:])])
    data = {"paths": paths, "lines": names, "vehicles": vehicles}
    (PUBLIC / "front/lights.json").write_text(json.dumps(data, separators=(",", ":")) + "\n")
    print(f"{len(frames[0]['changed'])} vehicles in the recording's first moment, for the headline; {len(vehicles)} drawn as lights")


def city():
    """Ink for the land, a paler shore, and the water gone to the page's colour (#0b0d11)."""
    tile, width, height = 512, 3000, 2160
    art = Image.new("RGB", (width, height))
    for c in range(math.ceil(width / tile)):
        for r in range(math.ceil(height / tile)):
            file = PUBLIC / f"sf/z1/{c}_{r}.jpg"
            if file.exists():
                art.paste(Image.open(file), (c * tile, r * tile))
    a = np.asarray(art).astype(np.float32)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    water = ndimage.binary_closing((g - r > 34) & (b > g - 14) & (b > 140), iterations=2)
    label, _ = ndimage.label(water)
    big = np.bincount(label.ravel()) > 1500
    big[0] = False
    water = ndimage.gaussian_filter(big[label].astype(np.float32), 1.2)
    page = np.array([11, 13, 17.0])
    land = np.array([17, 20, 26.0]) + (a.mean(-1, keepdims=True) / 255) ** 1.5 * np.array([52, 56, 64.0])
    soft = ndimage.gaussian_filter(water, 3)
    shore = np.clip(soft * 4 * (1 - soft), 0, 1)[..., None]
    water = water[..., None]
    out = land * (1 - water) + page * water + shore * np.array([10, 13, 18.0]) * (1 - water)
    y, x = np.mgrid[0:height, 0:width]
    edge = np.clip(np.minimum(np.minimum(x, width - 1 - x), np.minimum(y, height - 1 - y)) / 160, 0, 1)[..., None]
    out = out * edge + page * (1 - edge)
    Image.fromarray(np.clip(out, 0, 255).astype("uint8")).save(PUBLIC / "front/city.webp", quality=72, method=6)


if __name__ == "__main__":
    lights()
    city()
