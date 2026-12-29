"""survey.ql evaluated on the BBBike extract, since Overpass is not reachable here."""

import json

import osmium
from geometry import INPUT

P = str(INPUT) + "/"
out = []
for w in (
    osmium.FileProcessor(P + "complete.pbf", osmium.osm.NODE | osmium.osm.WAY)
    .with_locations()
    .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
):
    t = dict((k.k, k.v) for k in w.tags)
    if not t:
        continue
    ok = (
        (
            t.get("amenity") == "parking"
            and not any(
                s in t.get("parking", "")
                for s in ("underground", "multi-storey", "rooftop")
            )
        )
        or (t.get("natural") == "water" and t.get("water") != "ocean")
        or t.get("leisure") in ("pitch", "golf_course", "park", "garden")
        or t.get("landuse") in ("grass", "cemetery")
        or t.get("railway") == "rail"
    )
    if not ok:
        continue
    if any(not n.location.valid() for n in w.nodes):
        continue
    g = [dict(lat=n.location.lat, lon=n.location.lon) for n in w.nodes]
    if any(37.707 < q["lat"] < 37.833 and -122.526 < q["lon"] < -122.34 for q in g):
        out.append(dict(type="way", id=w.id, tags=t, geometry=g))
json.dump(dict(elements=out), open(P + "survey.json", "w"))
print(len(out), "ways")
