# All SF map

This map has its own north-up projection and camera. It covers longitude
−122.526 to −122.340 and latitude 37.699 to 37.840. Ocean Beach, the Golden
Gate, Treasure Island and Bayshore fit in the same frame. The county line
at Daly City is on land. There is no coverage of the Farallon Islands.

The projected canvas stays 1500 × 1080 units so the tiles and routes line
up. Both apps fit a 1500 × 1032 view. The fog runs straight across the
northern edge above the Marin Headlands, the Golden Gate Bridge and
Treasure Island. The southern margin starts just beyond Bayshore at
y = 1016. BART and Caltrain continue past their last visible stops into
the fog.
The Caltrain approach uses a single curve through the mapped yard tracks
between 4th & King and the tunnel. The map and the vehicle placement code
both read this curve from `rail.json`.

Every ground point moves up 0.125 units
per metre of elevation. The terrain grid has 321 × 241 nodes including
both edges. The server interpolates the same grid before snapping reported
vehicles to their routes. Height shading makes the hills legible at city
scale. Buildings, tree crowns and bridges have illustrative heights and
details. The footprint survey predates some construction. The city overview
is a reduction of the detailed tiles.

## Rebuild

Use Python 3.12 with [the corridor dependencies](../pilot/requirements.txt)
and pyshp for the water extract. Keep the inputs in `.local/coverage/` at
the repo root. No 511 token belongs in this directory. The app only
uses the generated tiles, overview, height grid and projected network.
[Source terms](../../NOTICE.md#all-sf) apply to the inputs.

| Local file | Source |
| --- | --- |
| `SF.zip`, `CT.zip`, `GG.zip` | [511 static transit feeds](https://511.org/open-data/transit) for operators SF, CT and GG, with the token in `API_511_TOKEN` (see below) |
| `SM.zip` | [SamTrans GTFS](https://www.samtrans.com/developer) |
| `bart.zip` | [BART GTFS](https://www.bart.gov/schedules/developers/gtfs), used for station locations and track geometry |
| `streets.json` | DataSF 3psu-pn9h, fields line, street and layer |
| `parks.json` | DataSF gtr9-ntp6, fields property_name and shape |
| `land.json` | DataSF txuc-3kzm, the_geom |
| `buildings.json` | DataSF ynuv-fyni in sf16_bldgid order, one Socrata record per line |
| `survey.json` | Run [survey.ql](survey.ql) in Overpass and save the original JSON |
| `counties.json` | Census [county boundaries in GeoJSON](https://raw.githubusercontent.com/plotly/datasets/master/geojson-counties-fips.json) with five-digit FIPS IDs |
| `lakes.zip` | [2025 Census area water for SF](https://www2.census.gov/geo/tiger/TIGER2025/AREAWATER/tl_2025_06075_areawater.zip) |
| `X-Y.png` | [Terrarium tiles](https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/653/1582.png) at zoom 12, x 653–656 and y 1582–1584 |

Take Muni and Golden Gate Transit from 511 only, whose
[agreement](https://511.org/media/6658/show) covers their use in the app. No
published terms were found for Golden Gate Transit's own feed, and SFMTA's runs
weeks behind. Each download counts toward the token's 60 requests an hour. If the
token isn't in the environment, load it from `worker/.dev.vars` in a subshell:
`(set -a; . worker/.dev.vars; set +a; npm run check:feeds)`.

```sh
for id in SF GG; do
  curl -fsS "https://api.511.org/transit/datafeeds?operator_id=$id&api_key=$API_511_TOKEN" -o .local/coverage/$id.zip
done
```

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
python art/sf/bus.py
python -m unittest discover -s art/sf
```

Render once at 12000 × 8640 to keep shadows and outlines continuous
across tile boundaries. The four levels have 512 px tiles and cropped
outer edges. The overview can show the whole map before any tiles arrive.
The GTFS build keeps boarding locations from all passenger trips and
pictures the most frequent shape in each direction plus branches serving
additional stops. A stop shared by several services lists all its lines.
A platform record is not necessarily a distinct physical station.

## Transit layers

Rebuild the rail and bus data together when updating the schedules.
`rail.py` preserves platform coordinates and identifiers, assigning a common
name to platforms at each station. The map and stop picker use that name
to group services. Review new GTFS spellings against the alias list.
`bus.py` exports projected bus paths, passenger stops and the Worker’s Muni and Caltrain
destination lookup, including short turns. Use `python art/sf/bus.py --regional-only GG SM`
with either or both operators to update their paths and stops without rebuilding
Muni or the destination lookup. This requires the terrain tiles, those operators'
GTFS files and the existing `bus.json`. Regional paths use 511 operator prefixes
so that, for example, `GG:120` and `SM:120` remain separate.

Run `python art/sf/bus.py --stops-only SF GG SM` with any subset of the
three operators to refresh their stops without changing paths or destinations.
Each route’s `stops` holds the most frequent in-frame passenger sequence per
GTFS direction, including repeated visits on loops. Additional platforms on
other trips follow with `variant: true`. This is a line overview. A specific
trip may skip stops. Only the names, positions and order of stops are
retained. Coordinates use the same terrain projection as the vehicle feed.
Each Muni route's `pace` is the median speed of its scheduled daytime trips, stops
included, in map units (about 12 m) a minute. The vehicle card estimates a bus's
next stops with it. A route without one uses the default in `shared/src/city-next.ts`.
The import fails if any scheduled Muni direction on the map has no stops,
which is what an expired or partial feed looks like. Check the dates
in the feed's `calendar.txt` before importing, and refresh the stops when
SFMTA changes service. 511 writes stop names in title case, such as "Sf Zoo" and
"Mcallister St". `stop_name` in `bus.py` corrects them, so look over the names
after importing.

### Checking for new schedules

`npm run check:feeds` compares what the app bundles for Muni, BART, Caltrain,
Golden Gate Transit and SamTrans with what is published now. It reads Muni and
Golden Gate Transit from 511, with the token in `API_511_TOKEN`. An agency reads `new` when its stops or trips changed or a later
schedule is out, `ending` when the bundled schedule has 14 days or less left
or the source itself has gone stale, and `failed` when its feed can't be read.

Refresh when Caltrains leave 4th & King with `npm run build:caltrain`, which
writes `worker/src/caltrain-departures.json`. It takes the timetable in force
that day, so run it again once a new one starts. `--accept CT` is refused until
that file matches the feed.

After refreshing Caltrain, Golden Gate Transit, SamTrans or BART data, or Muni's
stops in `bus.json`, run `npm run check:feeds -- --accept GG` (SF, BA, CT, GG and
SM, separated by commas) and commit `tools/gtfs/feeds.json` with the data. Add
`--dir .local/coverage` to record the files just imported instead of downloading
them again.

## Citywide close-ups

The same projected plane extends to 96,000 × 69,120 pixels. At full zoom,
a horizontal metre spans about 5.85 pixels. Roofs, yards, parks, beaches and
parking lots are painted from the USDA aerial photographs. Façades follow the
assessor's year and use, as on the Market Street map, and the buildings near
Market Street are that map's own. Streets, tracks and landmarks stay drawn, so
live vehicles read clearly and no photographed car sits under them. Terrain
displaces every ground feature, including transit stops.
The middle levels (z2 and z3) come from the same detailed render where it
exists. All zooms are reductions of z6 and share one shading of open water,
so the map keeps one look at every zoom.
The browser and iPhone fetch z4 through z6 in 1,024-pixel WebP tiles on
demand. The app bundles the smaller levels and the sparse tile index.

Use the dependencies above plus rasterio 1.5.2, pyproj 3.8.0 and osmium
4.4.0. Allow several GB for inputs and scratch files. Start from the base
render above and run these commands once from the root.

```sh
curl -fL https://download.bbbike.org/osm/bbbike/SanFrancisco/SanFrancisco.osm.pbf -o .local/coverage/complete.pbf
python art/sf/streets_data.py
python art/sf/aerial.py
python art/sf/highways.py
python art/sf/blocks_data.py
python art/pilot/snapshot.py restore
python art/sf/photo.py
python art/sf/surveyed.py --jobs 4
python art/sf/audit.py
python art/sf/pyramid.py
python -m unittest discover -s art/sf
```

`photo.py` also needs the assessor's 2025 roll, with only the year and use:

```sh
curl -fsSL 'https://data.sf.gov/resource/wv5m-vpq2.json?$select=use_definition,year_property_built,the_geom&$where=closed_roll_year=%272025%27%20AND%20the_geom%20IS%20NOT%20NULL&$limit=300000' -o .local/coverage/roll.json
```

If Overpass is out of reach, `python art/sf/survey_extract.py` answers
`survey.ql` from `complete.pbf` instead.

Delete `city-photo.npy` first after changing how the photographs are balanced;
`photo.py` otherwise fills only the gaps in it.

`photo.py` resamples the 60 cm photographs onto the map's plane (12 GB in
`.local/coverage/`) and measures how far each roof leans away from its
footprint. `detail.py` draws one tile's streets, water and paths, and
`surveyed.py` paints the photographs around them, then the buildings and tree
crowns. On four cores the photographs take about 8 minutes and the tiles about
an hour. NOAA's sharper 2025 photographs are left out on purpose: they stop
short of the southwest, and their winter shadows leave a line through Golden
Gate Park.

The street script queries only geometry and rendering attributes. The
aerial script downloads the 1.2 m overviews of 15 USDA NAIP tiles. It
projects them onto the same height grid as the map. Keep the imagery,
derived color grids, street surveys and indexes local. The illustrated
WebP files, JPEG levels and detail.json are the shipping assets.

For the Marin Headlands, `blocks_data.py` joins the shoreline in
`complete.pbf` and includes the tidal rocks and water around the bridge.
Rebuild the block index before the detail tiles when the coast changes.
`pyramid.py` carries the new coast into the overview. Inspect the open
water on both sides of the Golden Gate Bridge at each zoom level.

To iterate, pass individual column_row keys to surveyed.py. Review adjacent
tiles together at 100 percent. Run audit.py before and after each pass
with separate `--csv` output paths. It compares each tile to the registered
survey for vegetation coverage, expanses of flat paving and detail density.
Use outliers to choose places for visual inspection. A sports field can
legitimately have low detail, and a tall roof can hide a planted courtyard.
Inspect streets, park paths and bridge approaches separately. The aerial
survey predates recent construction. Individual doors, parked cars, roof
equipment, lighting, fences and traffic markings are illustrative.

### Rebuild the All SF trip planner

From the repository root, fetch the same DataSF surveys used by the map.
The street survey supplies intersection IDs, address ranges and geometry.
The land polygons exclude fixes on the bay or in neighboring cities.

```sh
mkdir -p .local/coverage
curl -fsSL 'https://data.sf.gov/resource/3psu-pn9h.json?$limit=50000&$where=active=true' -o .local/coverage/streets.json
curl -fsSL 'https://data.sf.gov/resource/txuc-3kzm.json?$limit=10000' -o .local/coverage/land.json
python3 tools/city/network.py
node tools/city/build-ios.mjs
npm test -- city-planner.test build-ios.test
```

Rebuild the network after changing the surveys, `web/public/sf/rail.json` or
`worker/src/sf-elevation.json`. After changing the shared TypeScript planner,
rerun the Node command to update the JavaScriptCore bundle. Commit the generated
files in `shared/data/` so Xcode can build without Node or a network connection.
The planner uses primary shapes in both directions. Arrivals are the agency's
predictions where a vehicle carries them (`stops` and `next` in
`/api/sf-vehicles`, `due` and `later` for a Muni bus). Otherwise they are inferred from recent positions, headings
and known destinations. Trains have no service calendar.

`journeys` (`shared/src/city-journeys.ts`) also plans with Muni's buses and one
change, and `follow` keeps such a trip up to date once it has started. The new
home asks for both, on the website and the iPhone. A bus too far ahead to be
predicted comes from `shared/data/city-timetable.json`. The iPhone app has a copy,
which it only loads for the new home: `timetabled`
(`shared/src/stop-timetable.ts`) lists a stop's buses after the last live one. Rebuild it
from the same 511 file whenever `bus.json` or Muni's schedule changes, after
`muni-stops.py`. A line whose stops changed is left out until it is, a test fails,
and past the last day of the schedule there are no timetable buses at all. It
stops if a trip has a stop where riders can't board or can't get off: the planner
doesn't know about those, and Muni's feed had none on 2027-01-01.

```sh
python3 tools/city/timetable.py .local/coverage/SF.zip
python3 tools/city/muni_schedule.py .local/coverage/SF.zip   # the Worker's, with trains and trip ids: both have to come from one file
(cd tools/city && python3 -m unittest test_timetable test_muni_schedule)
npx tsx tools/city/journeys.ts   # 200 trips, checked against each bus's own times, and how long they take
```

511 names a predicted Muni stop by its code. `worker/src/sf-muni-stops.json`
gives the rail stop behind each code, and `worker/src/sf-bus-stops.json` the
codes of each bus line's stops, in the order of `web/public/sf/bus.json`.
Rebuild both when Muni moves or adds a stop, after `rail.json` and `bus.json`,
from the same 511 file:

```sh
python3 tools/city/muni-stops.py .local/coverage/SF.zip
```

`timedJourneys` (`shared/src/city-timed.ts`) plans for a time that the rider picks, to
leave by or to be there by. It also needs `shared/data/rail-timetable.json`, with the
trains of Muni, BART and Caltrain. Rebuild it from the three agencies' files when one
of their schedules or the stops in `city-network.json` change. A line whose stops
changed is left out until it is, and a test fails. Outside the days of an agency's
file, the page says that its timetable is missing.

BART's file for a new timetable only has the days from its start. Until then, add the
one that is still in force as a fourth file. BART keeps it on its page for developers.
`timed.ts` takes one BART file at a time.

```sh
npx tsx tools/city/rail-timetable.ts SF.zip BA.zip CT.zip [BA-in-force.zip]
npx tsx tools/city/timed.ts SF.zip BA.zip CT.zip 240   # checks trips against those files, read on their own, and looks for a later start that was missed
```

A bus's times are packed by their place in its line's list of stops
(`shared/src/city-bus-times.ts`), with a key made from that list. An iPhone app
built with an older `bus.json` sees another key for a line whose stops changed,
so until the app is updated it estimates that line's current trips and leaves out
each bus's next trip. The recorded demo (`web/public/demo/sf.json`) has keys too.
Run `npm run rekey:demo` after changing the lists and before committing. It moves
the demo's times from the committed lists to the new ones.
