"""Stage only the five approved PNGs under ignored local data/."""

import json
import sys
from hashlib import sha256
from pathlib import Path

file = Path(sys.argv[1])
manifest = file.read_bytes()
if (
    sha256(manifest).hexdigest()
    != "ef77831ebf768cef8139dbd31139698dfb867a6338fc8d4cd71f6747be41f21f"
):
    raise SystemExit("Unexpected manifest revision")
files = {}
for item in json.loads(manifest)["files"]:
    raw = (file.parent / item["path"]).read_bytes()
    if len(raw) != item["bytes"] or sha256(raw).hexdigest() != item["sha256"]:
        raise SystemExit(item["id"])
    files[item["id"] + ".png"] = raw
out = Path(__file__).parent / "data" / "sample"
out.mkdir(parents=True, exist_ok=True)
for name, raw in files.items():
    (out / name).write_bytes(raw)
    print(name, len(raw), sha256(raw).hexdigest())
