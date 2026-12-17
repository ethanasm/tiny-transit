"""Compile All SF's offline search and routing index from the map's original sources."""
import json
import math
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / ".local/coverage"
GRID = json.loads((ROOT / "worker/src/sf-elevation.json").read_text())
RAIL = json.loads((ROOT / "web/public/sf/rail.json").read_text())


def project(lon, lat):
    """Match the relief displacement in worker/src/sf-vehicles.ts."""
    x, y = (lon + 122.526) * 1500 / 0.186, (37.84 - lat) * 1080 / 0.141
    u = max(0, min(319.9999, x * 320 / 1500))
    v = max(0, min(239.9999, y * 240 / 1080))
    i, j = int(u), int(v)
    def row(k):
        return GRID["values"][k] * (1 - u + i) + GRID["values"][k + 1] * (u - i)
    k = j * 321 + i
    z = row(k) * (1 - v + j) + row(k + 321) * (v - j)
    return [round(x, 2), round(y - z * 0.125, 2)]


def simplify(points, tolerance):
    if len(points) <= 2:
        return points
    (x, y), (x1, y1) = points[0], points[-1]
    dx, dy = x1 - x, y1 - y
    size = dx * dx + dy * dy or 1
    split, worst = 0, tolerance
    for i, (a, b) in enumerate(points):
        t = min(1, max(0, ((a - x) * dx + (b - y) * dy) / size))
        distance = math.hypot(a - x - t * dx, b - y - t * dy)
        if distance > worst:
            worst, split = distance, i
    if not split:
        return [points[0], points[-1]]
    return simplify(points[:split + 1], tolerance)[:-1] + simplify(points[split:], tolerance)


def streets():
    names, vertices, points, edges = {}, {}, [], []
    def node(key, point):
        if key not in vertices:
            vertices[key] = len(points)
            points.append(point)
        return vertices[key]

    rows = json.loads((SOURCE / "streets.json").read_text())
    for r in sorted(rows, key=lambda r: r["cnn"]):
        # Only public surface streets and paths. Use the survey's intersection IDs
        # so a bridge over another street doesn't create a phantom crossing.
        if not r["layer"].startswith(("STREETS", "PARKS")):
            continue
        name = r.get("streetname", "")
        if not name or re.search(r"\b(RAMP|FWY|TUNL|TUNNEL|HWY)\b", name):
            continue
        if not all(r.get(field) for field in ("f_node_cnn", "t_node_cnn", "line")):
            continue
        coords = r["line"]["coordinates"]
        if min(p[1] for p in coords) < 37.7075:
            continue
        way = simplify([project(*p) for p in coords], 0.35)
        a, b = node(r["f_node_cnn"], way[0]), node(r["t_node_cnn"], way[-1])
        if a == b:
            continue
        name = re.sub(r"^0(\d)", r"\1", name).title()
        name = re.sub(r"^(\d+)(St|Nd|Rd|Th) ", lambda m: m[0].lower(), name)
        numbers = [int(float(r.get(f, "0"))) for f in ("lf_fadd", "rt_fadd", "lf_toadd", "rt_toadd")]
        low = min((n for n in numbers[:2] if n > 0), default=0)
        high = max(numbers[2:])
        edges.append([a, b, names.setdefault(name, len(names)), low, high, *way[1:-1]])
    # Filter isolated survey fragments (including a disconnected Berry St
    # segment at Oracle Park). Otherwise a rider can snap to a dead end
    # instead of the adjacent street network. Retain both island networks.
    adjacent = [set() for _ in points]
    for a, b, *_ in edges:
        adjacent[a].add(b)
        adjacent[b].add(a)
    visited, connected = set(), set()
    for start in range(len(points)):
        if start in visited:
            continue
        group = {start}
        queue = [start]
        while queue:
            current = queue.pop()
            for other in adjacent[current] - group:
                group.add(other)
                queue.append(other)
        visited.update(group)
        if len(group) > 4:
            connected.update(group)
    return dict(points=points, edges=[e for e in edges if e[0] in connected], names=list(names))


def land():
    polygons = json.loads((SOURCE / "land.json").read_text())[0]["the_geom"]["coordinates"]
    return [simplify([[round(x, 6), round(y, 6)] for x, y in p[0]], 0.00002)
            for p in polygons if max(y for x, y in p[0]) > 37.708]


if __name__ == "__main__":
    data = dict(**streets(), land=land(), grid=GRID, rail=RAIL)
    (ROOT / "shared/data/city-network.json").write_text(json.dumps(data, separators=(",", ":")) + "\n")
