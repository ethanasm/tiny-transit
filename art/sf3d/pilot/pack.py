"""Assemble only the approved static pilot resources into a private directory."""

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
brain, out = (Path(p).resolve() for p in sys.argv[1:3])
out.mkdir(parents=True, exist_ok=True)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def pinned(path, digest):
    data = path.read_bytes()
    if sha(data) != digest:
        raise ValueError("source drift " + str(path))
    return data


def write(path, data):
    p = out / path
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(
        data
        if isinstance(data, bytes)
        else json.dumps(data, separators=(",", ":")).encode()
    )


def git(*args):
    return subprocess.check_output(["git", "-C", str(repo), *args], text=True).strip()


revision = git("rev-parse", "HEAD")
if git("status", "--porcelain", "--untracked-files=no", "--", "art/sf3d") or git(
    "ls-files", "--others", "--exclude-standard", "art/sf3d/pilot"
):
    revision += "+local"
d = base / "data"
manifest = json.loads(
    pinned(
        d / "manifest.json",
        "f652f2df6d8345f19dd1d17a14d1f1f699695a94cc1d39cbe32eaab4f80bc6c1",
    )
)
for name, desc in manifest["files"].items():
    if name != "recorded.json":
        write("data/" + name, pinned(d / name, desc["sha256"]))
path = "shared/fixtures/snapshot.recorded.json"
raw = json.loads(pinned(repo / path, manifest["sources"][path][1]))
keys = (
    "agency",
    "direction",
    "fixTime",
    "id",
    "lat",
    "line",
    "lon",
    "source",
    "tripId",
    "headsign",
)
raw["vehicles"] = [
    {k: v.get(k) for k in keys}
    for v in raw["vehicles"]
    if v["line"] in ["F", "T", "Yellow", "Red", "14", "N"]
]
ids = {v["tripId"] for v in raw["vehicles"]}
raw["trips"] = [
    v for v in raw["trips"] if v["tripId"] in ids and v.get("vehicleOnTrip")
]
write("data/replay.json", raw)
# The D5 compiler excludes whole landmark IDs. Restore the seven shared
# Salesforce tiers from the source in this isolated preview only.
cpath = "art/pilot/corridor.json.gz"
solids = json.loads(
    gzip.decompress(pinned(repo / cpath, manifest["sources"][cpath][1]))
)["solids"]["solids"]
plinth = []
for index in range(4902, 4909):
    bid, h, rings = solids[index]
    if bid != 43170 or h not in (21.1, 27.5):
        raise ValueError("shared tier changed")
    plinth.append(
        {
            "id": "43170-" + str(index),
            "rings": [r[:-1] if r[0] == r[-1] else r for r in rings],
            "base": 3.48 if index == 4902 else 26.58,
            "top": round(5.48 + h, 2),
        }
    )
write("data/shared.json", plinth)
mat = json.loads(
    pinned(
        brain / "projects/tiny-transit/art-direction/material-sample-v1.json",
        "ef77831ebf768cef8139dbd31139698dfb867a6338fc8d4cd71f6747be41f21f",
    )
)
for entry in mat["files"]:
    p = brain / entry["repoRelativePath"]
    write("data/sample/" + p.name, pinned(p, entry["sha256"]))
asset = "282f57763ec3845f505debdd18db85fcdda5424862ce54acd59560883e76892f"
archive = brain / "attachments/tt-city-a-v2-package.zip"
pinned(archive, asset)
catalog = []
with zipfile.ZipFile(archive) as z:
    for row in json.loads(z.read("landmark-collection-city-a-v2.json"))["landmarks"]:
        sid = row["siteId"]
        if sid not in ("A01", "A02"):
            continue
        spec = row["lods"]["lod0"]
        glb = z.read(spec["glbPath"])
        if sha(glb) != spec["glbSha256"]:
            raise ValueError(sid)
        write("data/" + sid + ".glb", glb)
        catalog.append(
            {
                "id": sid,
                "at": [*row["enuCenterMeters"], row["terrainElevationMeters"]],
                "yaw": row["rotationDeg"],
                "triangles": spec["triangles"],
                "bytes": len(glb),
                "sha256": sha(glb),
            }
        )
if [v["id"] for v in catalog] != ["A01", "A02"]:
    raise ValueError("unexpected collection")
write(
    "data/build.json",
    {
        "revision": revision,
        "catalog": catalog,
        "feeds": manifest["feeds"],
        "sources": manifest["sources"],
        "art": asset,
    },
)
for f in ["index.html", "pilot.css"]:
    write(f, (here / f).read_bytes())
write("base.css", (base / "style.css").read_bytes())
subprocess.run(
    [
        "node",
        "--input-type=module",
        "-e",
        """import {build} from 'esbuild';await build({entryPoints:['app.mjs'],bundle:true,alias:{three:'../node_modules/three/build/three.module.min.js'},minify:true,format:'iife',outfile:process.argv[1]});""",
        str(out / "app.js"),
    ],
    cwd=here,
    check=True,
)
write("THREE-LICENSE.txt", (base / "node_modules/three/LICENSE").read_bytes())
print(revision, catalog)
