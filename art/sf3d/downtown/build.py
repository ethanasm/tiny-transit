"""Build a private development entry. No edits to the pilot compiler or its output."""

import gzip
import hashlib
import json
import subprocess
import sys
import zipfile
from pathlib import Path

here = Path(__file__).resolve().parent
base = here.parent
repo = base.parents[1]
sys.path.insert(0, str(base))
import compile as sf
import neighborhood
import shapely as geo
from shapely.geometry import Point, Polygon, box

brain = Path(sys.argv[1]).resolve()
out = (
    Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else repo / "web/dev/downtown/map"
)
out.mkdir(exist_ok=True, parents=True)


def digest(b):
    return hashlib.sha256(b).hexdigest()


def check(b, h):
    if digest(b) != h:
        raise ValueError("Input drift " + h)
    return b


def write(k, b):
    p = out / k
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(
        b
        if isinstance(b, bytes)
        else json.dumps(b, separators=(",", ":"), allow_nan=False).encode()
    )


ref = "areas/qa/tiny-transit/runs/tt-0637/Downtown.zip"
pin = "28066cd0226f84df4081b7e7859eb5e5783d602bb20c65ab10d88af571091804"
check((brain / ref).read_bytes(), pin)
with zipfile.ZipFile(brain / ref) as z:
    for name, h in json.loads(z.read("Downtown/files.json")).items():
        if name.startswith("data/") and ".." not in name:
            b = check(z.read("Downtown/web/" + name), h)
            if name == "data/build.json":
                manifest = json.loads(b)
            elif name == "data/scene.json":
                scene = json.loads(b)
            elif name == "data/stations.json":
                stations = json.loads(b)
            elif name not in ["data/blocks.json", "data/canopies.json"]:
                write(name, b)
for spec in manifest["catalog"]:
    check((out / "data" / (spec["id"] + ".glb")).read_bytes(), spec["sha256"])
for path, (_, sha) in manifest["sources"].items():
    check((repo / path).read_bytes(), sha)
art = "projects/tiny-transit/research/tiny-transit-fleet-identification-v3.json"
artkey = "1942244f35c97e9a98aed5bfbf463b34eaa8d1ed179b09fbd81b04da812c3a69"
families = json.loads(check((brain / art).read_bytes(), artkey))["families"]
lookup = {
    "N": ("muni_metro", "siemens_s200_sf_1car"),
    "BART": ("bart", "bart_fotf_dynamic_consist"),
    "14": ("buses", "muni_60ft_artic_hybrid_xde60"),
}
for number in ("1040", "1052"):
    lookup[number] = (
        "f_streetcar",
        families["f_streetcar"]["rosterLiveries"][number]["subClass"],
    )
manifest["fleet"] = {}
for k, (family, variant) in lookup.items():
    metrics = families[family]["variants"][variant]
    manifest["fleet"][k] = {
        "variant": variant,
        "width": metrics["widthM"],
        "length": next(
            metrics[a]
            for a in [
                "lengthM",
                "lengthOverCouplersM",
                "lengthOverBodyM",
                "carLengthNominalM",
            ]
            if a in metrics
        ),
    }
# Extend survey coverage around Powell without changing the pilot or stretching its coast.
survey = json.loads(gzip.decompress((repo / "art/pilot/corridor.json.gz").read_bytes()))
city = survey["city"]
height = sf.elevation(sf.read("worker/src/sf-elevation.json"))
sf.BOUNDS = box(480, 520, 2400, 2440)
land = (
    geo.union_all([Polygon(r[0], r[1:]).buffer(0) for r in city["land"]])
    .intersection(sf.BOUNDS)
    .simplify(0.45)
)
geo.prepare(land)
points = {}
indices = []
for x in range(480, 2400, 40):
    for y in range(520, 2440, 40):
        cell = box(x, y, x + 40, y + 40)
        if not land.intersects(cell):
            continue
        patch = cell if land.contains(cell) else land.intersection(cell)
        for tri in geo.constrained_delaunay_triangles(patch).geoms:
            for e, n in tri.exterior.coords[:3]:
                indices.append(
                    points.setdefault((round(e, 2), round(n, 2)), len(points))
                )
scene["terrain"] = {
    "vertices": [[e, n, height(e, n)] for e, n in points],
    "indices": indices,
}
scene["roads"] = list(sf.streets(city, height))
scene["bounds"] = list(sf.BOUNDS.bounds)
scene["routes"] = list(
    sf.routes(
        sf.read("shared/data/static.json"),
        height,
        sf.streetcar_tracks(sf.read(sf.TRACKS)),
    )
)
write("data/scene.json", scene)
write(
    "data/canopies.json",
    [
        [x, y, height(x, y)]
        for x, y, _ in city["trees"]
        if sf.BOUNDS.contains(Point(x, y))
    ][::4],
)
blocks = [
    b
    for b in sf.buildings(survey["solids"]["solids"], height)
    if land.covers(Polygon(b["rings"][0], b["rings"][1:]))
]
manifest["neighborhood"] = neighborhood.bind(brain, survey, blocks, write)
write("data/blocks.json", blocks)
for s in stations:
    for door in s["doors"]:
        for key in ["at", "landing"]:
            xy = door.get(key)
            if not xy:
                continue
            if not land.covers(Point(*xy)):
                raise ValueError("Entrance outside crop")
            xy.append(height(*xy))
    for xy in s["ring"]:
        xy.append(height(*xy))
write("data/stations.json", stations)
for x in range(6, 10):
    for y in range(1, 5):
        tile = f"{x}_{y}.jpg"
        write("data/context/" + tile, (repo / "web/public/sf/z2" / tile).read_bytes())
manifest["context"] = "web/public/sf/z2"
flat = "web/public/sf/overview.jpg"
write(
    "data/city.jpg",
    check(
        (repo / flat).read_bytes(),
        "ef09bccc0e6020a144ff9745dbf48859b358033552f9afd9e0292e8020d28a0f",
    ),
)


def git(*args):
    return subprocess.check_output(["git", "-C", str(repo), *args], text=True).strip()


dirty = git("status", "--porcelain", "--", "art/sf3d/downtown", "web/dev/downtown")
manifest.update(
    revision=git("rev-parse", "HEAD") + ("+local" if dirty else ""),
    reference=[ref, pin],
    identification=[art, artkey],
    flat=[flat, digest((repo / flat).read_bytes())],
    stationDiagrams=[s["source"] for s in stations],
    bounds=scene["bounds"],
    height="survey metres with schematic bore levels",
    fallback="recorded snapshot, representative single bodies, original flat city layer",
    files={
        str(p.relative_to(out)): digest(p.read_bytes())
        for p in sorted((out / "data").rglob("*"))
        if p.is_file() and p.name != "build.json"
    },
)
write("data/build.json", manifest)
for k in ["index.html", "downtown.css"]:
    write(k, (here / k).read_bytes())
write("base.css", (base / "style.css").read_bytes())
write("THREE-LICENSE.txt", (base / "node_modules/three/LICENSE").read_bytes())
subprocess.run(
    [
        str(repo / "node_modules/.bin/esbuild"),
        "app.mjs",
        "--bundle",
        "--format=iife",
        "--minify",
        "--alias:three=../node_modules/three/build/three.module.min.js",
        "--outfile=" + str(out / "app.js"),
    ],
    cwd=here,
    check=True,
)
print(
    manifest["revision"],
    manifest["fleet"],
    len(blocks),
    "buildings",
    len(scene["roads"]),
    "roads",
    len(scene["routes"]),
    "routes",
)
