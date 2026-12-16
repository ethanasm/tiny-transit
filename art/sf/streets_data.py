"""Download public DataSF survey inputs for high-detail blocks."""

import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlencode

DATA = Path(__file__).resolve().parents[2] / ".local/coverage"
SOURCES = {
    "parcels": ("acdm-wktn", "shape", "active=true"),
    "trees": (
        "tkzw-k3nq",
        "longitude,latitude,mapdbh",
        "planttype='Tree' AND longitude IS NOT NULL AND latitude IS NOT NULL",
    ),
    "crossings": ("g9zy-srvv", "shape", "continental='YES'"),
    "redlanes": (
        "u453-mbgq",
        "st_name,direction,shape",
        "status='Existing permanent transit lanes' AND redlane='red lane'",
    ),
    "roads": ("3psu-pn9h", "cnn,street,oneway,layer,line", "active=true"),
    "curbs": ("wntw-x37e", "street_cnn,shape", "street_cnn IS NOT NULL"),
}

for offset in (250000, 500000, 750000):
    SOURCES[f"curbs{offset}"] = SOURCES["curbs"]


def fetch(key):
    table, fields, where = SOURCES[key]
    out = DATA / (key + ".json")
    if out.exists():
        return
    url = f"https://data.sf.gov/resource/{table}.json?" + urlencode(
        {
            "$select": fields,
            "$where": where,
            "$order": ":id",
            "$limit": 250000,
            "$offset": int(key[5:]) if key.startswith("curbs") and key[5:] else 0,
        }
    )
    tmp = out.with_suffix(".part")
    subprocess.run(
        ["curl", "-fsSL", "--max-time", "240", "--retry", "2", url, "-o", str(tmp)],
        check=True,
    )
    tmp.rename(out)
    print(key, out.stat().st_size, flush=True)


if __name__ == "__main__":
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(fetch, SOURCES))
