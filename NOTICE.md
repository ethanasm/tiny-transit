# Rights and third-party material

This repository has no open-source license. The source is shared publicly
for reference: you're welcome to read it and learn from it, but no
permission is granted to copy, modify, distribute or reuse it beyond what
GitHub's terms allow (viewing and forking on GitHub). Contributions are
welcome; see [`CONTRIBUTING.md`](CONTRIBUTING.md).

It holds two kinds of material: its own code and artwork, and third-party
map art and data that belong to others and are included only so the project
builds and runs.

## This repository's own code and artwork

© 2026 Ethan Smith. All rights reserved. That covers:

- All source code: TypeScript, Swift, Python, shell, workflows, tests and
  build scripts.
- The documentation.
- The vehicle sprites (`web/public/sprites/` and the PNG renders in
  `ios/TinyTransit/Assets.xcassets/Sprites/`), drawn in code by
  `art/draw_vehicles.py`.
- The logo and app icons (`tools/icons/icon.svg` and its renders in
  `web/public/icons/`, `web/public/favicon.svg` and
  `ios/TinyTransit/Assets.xcassets/AppIcon.appiconset/`).
- Hand-made sample fixtures: `shared/fixtures/static.sample.json` and
  `shared/fixtures/snapshot.sample.json`.

BART and Muni are trademarks of the San Francisco Bay Area Rapid Transit
District and the San Francisco Municipal Transportation Agency. They are
used here only to say which vehicles are shown. This project is not
affiliated with or endorsed by either agency, 511.org or the Metropolitan
Transportation Commission. No agency logos are used.

## Third-party material

None of the following belongs to this project. Each stays with its owners,
under their terms.

### The map art

`web/public/map/` and everything derived from it: the copy the iPhone app
bundles at build time, any later versions of the tiles, and the parts of
the screenshots in `web/screenshots/` and `ios/screenshots/` that show the
map.

The map was made by redrawing Google Earth 3D views with an image model and
stitching the results. The base imagery is Google's and its data
providers', and this repository grants no rights to it. Credit: Google
Earth. It will be replaced with a base drawn from openly licensed data
before the iPhone app is released publicly.

### Open-data illustration pilot

The survey snapshots in `art/pilot/` and the alternative illustration in
`web/public/lidar/` use public elevation and municipal records. The
alternative tiles, water and building masks and window positions are drawn
independently of the classic map imagery. The renderer shares the app's
coordinate grid and extent. See [municipal data sources and processing](art/pilot/CITY.md).

- U.S. Geological Survey, [3DEP lidar point cloud](https://data.usgs.gov/datacatalog/data/USGS%3Ab7e353d2-325f-4fc6-8d95-01254705638a),
  [CA_SanFrancisco_1_B23](https://usgs-lidar-public.s3.amazonaws.com/CA_SanFrancisco_1_B23/ept.json).
  USGS identifies 3DEP products as public domain.
- City and County of San Francisco, DataSF.
  [Streets](https://data.sf.gov/api/views/3psu-pn9h.json),
  [Digital Curb](https://data.sf.gov/api/views/wntw-x37e.json),
  [Continental Crosswalks](https://data.sf.gov/api/views/g9zy-srvv.json),
  [24hr Transit Only Lanes](https://data.sf.gov/api/views/u453-mbgq.json),
  [Street Tree Inventory](https://data.sf.gov/api/views/tkzw-k3nq.json),
  [SF Shoreline and Islands](https://data.sf.gov/api/views/txuc-3kzm.json)
  and [Recreation and Parks Properties](https://data.sf.gov/api/views/gtr9-ntp6.json).
  All seven datasets list the [Open Data Commons Public Domain Dedication
  and License](https://opendatacommons.org/licenses/pddl/1-0/) in their metadata.

- The local Salesforce Park study uses the NOAA National Geodetic Survey
  [2025 San Francisco, Oakland and Richmond four-band mosaic](https://www.fisheries.noaa.gov/inport/item/75476)
  under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
  `art/pilot/park-survey.json` stores the derived vegetation coverage.
  The imagery is excluded from the app bundles.

### OpenStreetMap data

- `shared/data/market-stations.json`, schematic station outlines and mapped
  entrances derived from OpenStreetMap platforms, corridors, stairs and
  subway entrance nodes via [Overpass](https://overpass-api.de/). The approximate
  Church elevator position also uses the [2100 Market Street plan](https://commissions.sfplanning.org/cpcpackets/2019-020070CUA.pdf#page=21).
- `tools/osm/cache/overpass.json`, a saved Overpass API response.
- `shared/data/lanes.json`, the lanes and signals built from it.
- `tools/osm/cache/routes.json`, a saved and trimmed Overpass API response
  (roads and rails along the Muni street routes).
- `shared/data/market-streets.json`, Market cross streets extracted from `routes.json`.
- The street route shapes in `shared/data/static.json`, which are the GTFS
  shapes map-matched to those roads and rails.
- `web/public/map/occlusion.png` and `occlusion.json`, building heights from
  OpenStreetMap buildings, made by `art/pipeline/occlusion.py`. They sit in
  the map folder but are not part of the map art below.

© OpenStreetMap contributors. This data is available under the
[Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/),
and `lanes.json`, `market-stations.json`, `market-streets.json`, the street route shapes and the occlusion mask, as data
derived from it, are available under the ODbL too. See <https://www.openstreetmap.org/copyright>.

### Transit data from 511.org and BART

- `shared/data/static.json` and `shared/data/trip-index.json`, built from
  the Muni GTFS feed (via 511.org) and the BART GTFS feed.
- `worker/test/fixtures/*.pb`, recorded GTFS-Realtime feeds from 511.org
  (Muni) and BART.
- Files built from those recordings: `shared/fixtures/snapshot.recorded.json`,
  `web/src/test/metro-live.json` and the golden test files in
  `shared/fixtures/golden/`.

This data stays under its providers' terms:

- Muni data is provided by [511.org](https://511.org) under the 511 Data
  Disseminator Agreement.
- BART data is provided by [BART](https://www.bart.gov/schedules/developers)
  under the BART Developer License Agreement.

To reuse the data, get it from the providers under your own agreement with
them (a 511 API token comes with that agreement) rather than copying it from
this repository.
