"""Fetch OpenStreetMap buildings (with heights) covering the map, for occlusion.py and georef_check.py.
One POST to the public Overpass server, generic User-Agent, no retries. Writes map/osm_buildings/buildings.json.
  osm_buildings.py MAP_DIR"""
import json, math, os, sys, urllib.parse, urllib.request
import numpy as np
m = json.load(open(f"{sys.argv[1]}/manifest.json")); o, g = m["origin"], m["georef"]
A = np.array([[g[0], g[1]], [g[3], g[4]]]); b = np.array([g[2], g[5]]); Ai = np.linalg.inv(A); cl = math.cos(math.radians(o["lat"]))
W, H, pad = m["width"], m["height"], 60 * m["pxPerMetre"]   # 60 m beyond the edges: tall buildings just outside lean in
pts = []
for x, y in [(-pad, -pad), (W + pad, -pad), (W + pad, H + pad), (-pad, H + pad)]:
    e, n = Ai @ (np.array([x, y]) - b); pts.append(f"{o['lat'] + n / 110540:.6f} {o['lon'] + e / (111320 * cl):.6f}")
poly = " ".join(pts)
q = f'[out:json][timeout:120];(way["building"](poly:"{poly}");way["building:part"](poly:"{poly}");relation["building"](poly:"{poly}"););out body;>;out skel qt;'
req = urllib.request.Request("https://overpass-api.de/api/interpreter", data=urllib.parse.urlencode({"data": q}).encode(),
                             headers={"User-Agent": "tiny-transit-art-pipeline/1.0"})
os.makedirs("map/osm_buildings", exist_ok=True)
data = urllib.request.urlopen(req, timeout=180).read()
open("map/osm_buildings/buildings.json", "wb").write(data)
print(f"{len(data) / 1e6:.1f} MB, {sum(1 for e in json.loads(data)['elements'] if e['type'] == 'way')} ways")
