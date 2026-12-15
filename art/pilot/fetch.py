"""Refresh the pilot from public data. No app assets or imagery are read."""

import json
import subprocess
from concurrent.futures import ThreadPoolExecutor
from math import cos, log, pi, radians, tan
from pathlib import Path
from threading import get_ident
from urllib.parse import urlencode

HERE = Path(__file__).resolve().parent
CACHE = HERE / ".local" / "data"
EPT = "https://usgs-lidar-public.s3.amazonaws.com/CA_SanFrancisco_1_B23"
CENTERS = {"rincon": (-122.39184, 37.78939), "financial": (-122.39835, 37.79375)}
CITY = {
    "streets": ("3psu-pn9h", "cnn,street,oneway,layer,line", "active=true"),
    "curbs": ("wntw-x37e", "curb_zone_id,street_cnn,shape", ""),
    "crossings": ("g9zy-srvv", "cnn,streetname,cross_street,continental,shape", ""),
    "transit": ("u453-mbgq", "st_name,direction,redlane,status,shape", ""),
    "trees": ("tkzw-k3nq", "longitude,latitude,mapdbh,planttype", ""),
}


def origin(name):
    lon, lat = CENTERS[name]
    return (
        6378137 * radians(lon),
        6378137 * log(tan(pi / 4 + radians(lat) / 2)),
        cos(radians(lat)),
    )


def download(url, path):
    target = CACHE / path
    if not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix(f".{get_ident()}.part")
        subprocess.run(
            [
                "curl",
                "-fsSL",
                "--retry",
                "3",
                "--retry-all-errors",
                "--max-time",
                "75",
                url,
                "-o",
                str(tmp),
            ],
            check=True,
        )
        tmp.replace(target)
    return target


def city(name, key):
    lon, lat = CENTERS[name]
    table, fields, where = CITY[key]
    meta = json.loads(
        download(
            f"https://data.sf.gov/api/views/{table}.json", table + ".json"
        ).read_bytes()
    )
    if meta.get("licenseId") != "PDDL":
        raise ValueError(f"Check license of {table}")
    field = fields.split(",")[-1]
    if key == "trees":
        geo = f"longitude between {lon - 0.003} and {lon + 0.003} and latitude between {lat - 0.0025} and {lat + 0.0025}"
    else:
        pad = {"streets": 0.006, "transit": 0.012}.get(key, 0.003)
        geo = f"within_box({field},{lat + pad},{lon - pad},{lat - pad},{lon + pad})"
    query = urlencode(
        {
            "$select": fields,
            "$where": geo + (" and " + where if where else ""),
            "$limit": 30000,
        }
    )
    rows = json.loads(
        download(
            f"https://data.sf.gov/resource/{table}.json?{query}",
            f"{name}/{key}-v2.json",
        ).read_bytes()
    )
    if len(rows) >= 30000:
        raise ValueError(f"{key} may be truncated")
    print(name, key, len(rows), flush=True)


def intersects(bounds, key, name):
    x, y, k = origin(name)
    d, i, j, h = map(int, key.split("-"))
    size = (bounds[3] - bounds[0]) / 2**d
    # Include nearer towers which project up into the frame.
    for lo, hi, base, index in zip(
        (x - 195 / k, y - 195 / k, -10),
        (x + 280 / k, y + 280 / k, 340),
        bounds,
        (i, j, h),
    ):
        if base + index * size > hi or base + (index + 1) * size < lo:
            return False
    return True


def nodes(name, depth):
    meta = json.loads(download(f"{EPT}/ept.json", "ept.json").read_bytes())
    if meta["srs"]["horizontal"] != "3857" or meta["dataType"] != "laszip":
        raise ValueError("Unexpected EPT metadata")
    todo = ["0-0-0-0"]
    while todo:
        root = todo.pop()
        path = f"ept-hierarchy/{root}.json"
        for key, n in json.loads(download(f"{EPT}/{path}", path).read_bytes()).items():
            if int(key.split("-")[0]) > depth or not intersects(
                meta["bounds"], key, name
            ):
                continue
            if n < 0:
                todo.append(key)
            elif n:
                yield key


def cloud(key):
    path = f"ept-data/{key}.laz"
    return download(f"{EPT}/{path}", path)


DEPTH = 8
if __name__ == "__main__":
    with ThreadPoolExecutor(6) as pool:
        city_jobs = [pool.submit(city, name, key) for name in CENTERS for key in CITY]
        keys = sorted({key for name in CENTERS for key in nodes(name, DEPTH)})
        print(len(keys), "cloud nodes", flush=True)
        jobs = [pool.submit(cloud, key) for key in keys]
        for job in city_jobs + jobs:
            job.result()
