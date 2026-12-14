"""Bare-earth heights on an 80 m grid in camera axes (l metres right, d metres forward of c00's target),
from the USGS elevation point service. Restartable: keeps what it already has in map/dem.json.
The grid is a rectangle around everything drawn; only the points near art are fetched (Market +-560 m,
the whole width at the bay end for the waterfront, and the whole width out to d 1680 for SoMa), and georef.Dem
fills the rest by interpolation. Open water comes back as no data, far below zero, or the bay floor's depth, and is
stored as 0."""
import json, math, os, time, urllib.request
o = json.load(open("spine/captures.json"))["caps"][0]
H, Rt = math.radians(225.3), math.radians(315.3)
step = 80
ls = list(range(-1840, 561, step)); ds = list(range(-640, 5441, step))
old = lambda l, d: l >= -1360 and ((l >= -560 and d >= -400) or d <= 240)   # the Market band, plus the full width at the bay end
wanted = lambda l, d: old(l, d) or d <= 1680                                  # plus SoMa, out to 4th & King and the T up 4th
path = "map/dem.json"
dem = json.load(open(path)) if os.path.exists(path) else {"step": step, "origin": [o["lat"], o["lon"]], "h": {}}
dem["ls"], dem["ds"] = ls, ds
n = 0
for d in ds:
    for l in ls:
        k = f"{l},{d}"
        if k in dem["h"] or not wanted(l, d): continue
        e = l * math.sin(Rt) + d * math.sin(H); nn = l * math.cos(Rt) + d * math.cos(H)
        lat = o["lat"] + nn / 110540; lon = o["lon"] + e / (111320 * math.cos(math.radians(o["lat"])))
        for t in range(5):
            try:
                v = json.load(urllib.request.urlopen(f"https://epqs.nationalmap.gov/v1/json?x={lon:.6f}&y={lat:.6f}&units=Meters&wkid=4326", timeout=20))["value"]
                v = float(v) if v not in (None, "") else 0.0
                # the bay comes back as its floor depth: the SoMa points flatten it to the water surface; the points
                # fetched before SoMa kept anything above -100 m, and keep that rule so the shipped map rebuilds as it was
                dem["h"][k] = (v if v > -100 else 0.0) if old(l, d) else max(v, 0.0); break
            except Exception:
                time.sleep(3 * (t + 1))
        n += 1
        if n % 50 == 0:
            json.dump(dem, open(path, "w")); print(n, flush=True)
json.dump(dem, open(path, "w")); print("done", len(dem["h"]))
