"""Reproducible private ZIP, including the unmodified QR library and license."""

import hashlib
import json
import sys
import zipfile
from importlib.metadata import distribution
import neighborhood
from pathlib import Path

here = Path(__file__).resolve().parent
web, target = map(Path, sys.argv[1:3])
files = {
    "launch.py": (here.parent / "pilot/launch.py").read_bytes(),
    "README.txt": (here / "USE.txt").read_bytes(),
}
allowed = {"THREE-LICENSE.txt", "app.js", "base.css", "index.html", "downtown.css"}
allowed.update(
    f"data/{name}.json"
    for name in ["scene", "blocks", "shared", "canopies", "build", "replay", "stations"]
)
allowed.update(f"data/{sid}.glb" for sid in ["A01", "A02", "A03"])
allowed.update(
    f"data/sample/tt-mat-{kind}-v1.png"
    for kind in ["stone", "glass", "roof", "stone-windows", "glass-windows"]
)
allowed.update(f"data/neighborhood/{name}.png" for name in neighborhood.FILES)
allowed.add("data/city.jpg")
allowed.update(f"data/context/{x}_{y}.jpg" for x in range(6, 10) for y in range(1, 5))
files["NOTICE.md"] = (here.parents[2] / "NOTICE.md").read_bytes()
files["LICENSE"] = (here.parents[2] / "LICENSE").read_bytes()
hashes = {}
for p in sorted(web.rglob("*")):
    if p.is_file():
        name = str(p.relative_to(web))
        if name not in allowed or p.is_symlink():
            raise ValueError("Unexpected file " + name)
        b = p.read_bytes()
        hashes[name] = hashlib.sha256(b).hexdigest()
        files["web/" + name] = b
if set(hashes) != allowed:
    raise ValueError("Incomplete map assets")
files["files.json"] = json.dumps(hashes, indent=2).encode()
qr = distribution("qrcode")
if qr.version != "8.2":
    raise ValueError("use qrcode 8.2")
for f in qr.files:
    name = str(f)
    if name.startswith("qrcode/") and "/tests/" not in name and name.endswith(".py"):
        files["vendor/" + name] = Path(f.locate()).read_bytes()
files["vendor/LICENSE-qrcode.txt"] = qr.read_text("LICENSE").encode()
with zipfile.ZipFile(target, "w") as z:
    for name in sorted(files):
        info = zipfile.ZipInfo("Downtown/" + name, (2027, 1, 2, 6, 52, 0))
        info.external_attr = 0o100644 << 16
        z.writestr(info, files[name], compress_type=zipfile.ZIP_DEFLATED)
print(hashlib.sha256(target.read_bytes()).hexdigest(), target.stat().st_size)
