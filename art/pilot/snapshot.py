"""Pin the derived geometry needed to render the corridor offline."""

import argparse
import gzip
import json

from lidar import HERE, TMP

FILE = HERE / "corridor.json.gz"
INPUTS = {
    "city": HERE / ".local/city.json",
    "solids": TMP / "buildings.json",
    "scene": TMP / "scene.json",
    "decks": TMP / "decks.json",
}


def freeze():
    doc = {name: json.loads(path.read_bytes()) for name, path in INPUTS.items()}
    # Street widths already incorporate curb measurements. Drop raw curb segments.
    doc["city"].pop("curbs", None)
    payload = json.dumps(doc, separators=(",", ":"), allow_nan=False).encode()
    FILE.write_bytes(gzip.compress(payload, mtime=0))


def read():
    return json.loads(gzip.decompress(FILE.read_bytes()))


def restore():
    doc = read()
    for name, path in INPUTS.items():
        path.write_text(json.dumps(doc[name], separators=(",", ":"), allow_nan=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["freeze", "restore"])
    if parser.parse_args().action == "freeze":
        freeze()
    else:
        restore()
