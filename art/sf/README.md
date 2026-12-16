# All SF map

This map has its own north-up projection and camera. It covers longitude
−122.526 to −122.340 and latitude 37.699 to 37.840. Ocean Beach, the Golden
Gate, Treasure Island and Bayshore fit in the same frame. The county line
at Daly City is on land. There is no coverage of the Farallon Islands.

The canvas is 1500 × 1080 units. Every ground point moves up 0.125 units
per metre of elevation. The terrain grid has 321 × 241 nodes including
both edges. The server interpolates the same grid before snapping reported
vehicles to their routes. Height shading and 25 m contour bands make the
hills legible at city scale. Buildings, tree crowns and bridges have
illustrative heights and details. The footprint survey predates some
construction. The city overview simplifies junctions, bridge approaches,
landmarks and parking stripes. It has separate artwork from Market Street.

## Rebuild

Use Python 3.12 with [the corridor dependencies](../pilot/requirements.txt)
and pyshp for the water extract. Keep the inputs in `.local/coverage/` at
the repo root. No GTFS credentials belong in this directory. The app only
uses the generated tiles, overview, height grid and projected network.
[Source terms](../../NOTICE.md#all-sf) apply to the inputs.

| Local file | Source |
| --- | --- |
| `SF.zip`, `CT.zip` | [511 static transit feeds](https://511.org/open-data/transit) for operators SF and CT |
| `bart.zip` | [BART GTFS](https://www.bart.gov/schedules/developers/gtfs), used for station locations and track geometry |
| `streets.json` | DataSF 3psu-pn9h, fields line, street and layer |
| `parks.json` | DataSF gtr9-ntp6, fields property_name and shape |
| `land.json` | DataSF txuc-3kzm, the_geom |
| `buildings.json` | DataSF ynuv-fyni in sf16_bldgid order, one Socrata record per line |
| `survey.json` | Run [survey.ql](survey.ql) in Overpass and save the original JSON |
| `counties.json` | Census [county boundaries in GeoJSON](https://raw.githubusercontent.com/plotly/datasets/master/geojson-counties-fips.json) with five-digit FIPS IDs |
| `lakes.zip` | [2025 Census area water for SF](https://www2.census.gov/geo/tiger/TIGER2025/AREAWATER/tl_2025_06075_areawater.zip) |
| `X-Y.png` | [Terrarium tiles](https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/653/1582.png) at zoom 12, x 653–656 and y 1582–1584 |

Fetch all rows for each DataSF dataset using the Socrata JSON endpoint
with a sufficient limit, for example
`https://data.sf.gov/resource/ynuv-fyni.json?$limit=220000&$order=sf16_bldgid`.
Run from the repo root with the environment active.

```sh
python - <<'PY'
import json, shapefile
with shapefile.Reader('.local/coverage/lakes.zip') as r:
    water = [v.shape.__geo_interface__ for v in r.iterShapeRecords()
             if v.record.MTFCC in ('H2030','H2040','H2041','H2051','H2053')]
with open('.local/coverage/lakes.json','w') as out:
    json.dump(water, out)
PY
python art/sf/geometry.py
python art/sf/footprints.py
python art/sf/render.py
python art/sf/rail.py
python -m unittest discover -s art/sf
```

Render once at 12000 × 8640 to keep shadows and outlines continuous
across tile boundaries. The four levels have 512 px tiles and cropped
outer edges. The overview can show the whole map before any tiles arrive.
The GTFS build keeps boarding locations from all passenger trips and
pictures the most frequent shape in each direction plus branches serving
additional stops. A stop shared by several services lists all its lines.
A platform record is not necessarily a distinct physical station.
