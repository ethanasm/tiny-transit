"""Bare-earth heights on an 80 m grid in camera axes (l metres right, d metres forward of c00's target),
from the USGS elevation point service. Restartable: keeps what it already has in map/dem.json."""
import json, math, os, time, urllib.request
o = json.load(open("spine/captures.json"))["caps"][0]
H, Rt = math.radians(225.3), math.radians(315.3)
step = 80
ls = list(range(-560, 561, step)); ds = list(range(-400, 5441, step))
path = "map/dem.json"
dem = json.load(open(path)) if os.path.exists(path) else {"step": step, "ls": ls, "ds": ds, "origin": [o["lat"], o["lon"]], "h": {}}
n = 0
for d in ds:
    for l in ls:
        k = f"{l},{d}"
        if k in dem["h"]: continue
        e = l * math.sin(Rt) + d * math.sin(H); nn = l * math.cos(Rt) + d * math.cos(H)
        lat = o["lat"] + nn / 110540; lon = o["lon"] + e / (111320 * math.cos(math.radians(o["lat"])))
        for t in range(5):
            try:
                v = json.load(urllib.request.urlopen(f"https://epqs.nationalmap.gov/v1/json?x={lon:.6f}&y={lat:.6f}&units=Meters&wkid=4326", timeout=20))["value"]
                dem["h"][k] = float(v); break
            except Exception:
                time.sleep(3 * (t + 1))
        n += 1
        if n % 50 == 0:
            json.dump(dem, open(path, "w")); print(n, flush=True)
json.dump(dem, open(path, "w")); print("done", len(dem["h"]))
