# Rights and third-party material

This repository has no open-source license. The source is shared publicly
for reference: you're welcome to read it and learn from it, but no
permission is granted to copy, modify, distribute or reuse it beyond what
GitHub's terms allow (viewing and forking on GitHub). Contributions are
welcome; see [`CONTRIBUTING.md`](CONTRIBUTING.md).

The repository also includes public survey data and third-party material.
Those sources retain the terms described below.

## This repository's own code and artwork

© 2026 Ethan Smith. All rights reserved. That covers:

- All source code: TypeScript, Swift, Python, shell, workflows, tests and
  build scripts.
- The documentation.
- Original illustration work on the LiDAR map, including custom landmarks.
  The underlying survey data retains its own terms.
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

## Map sources and third-party material

### Classic map

The Classic artwork in `web/public/map/` was made by redrawing Google Earth
3D views with an image model and stitching the results. Google and its data
providers retain their rights in the imagery. This repository grants no
rights to that imagery. Credit goes to Google Earth, including in screenshots
that show Classic.

Web and iOS Debug offer Classic. iOS Release builds, including TestFlight and
App Store archives, exclude the Classic tiles, masks and previews.

### LiDAR map

The [corridor renderer](art/pilot/CORRIDOR.md) draws the illustration in
`web/public/lidar/` from the following public sources. The renderer shares
the app's numerical projection, tile grid and coverage rectangles with
Classic. It generates the tiles, water and occlusion masks, and night window
positions independently of the Google Earth imagery.

- U.S. Geological Survey, [3DEP lidar point cloud](https://data.usgs.gov/datacatalog/data/USGS%3Ab7e353d2-325f-4fc6-8d95-01254705638a),
  [CA_SanFrancisco_1_B23](https://usgs-lidar-public.s3.amazonaws.com/CA_SanFrancisco_1_B23/ept.json).
  USGS identifies 3DEP products as public domain.
- City and County of San Francisco, DataSF.
  [Streets](https://data.sf.gov/api/views/3psu-pn9h.json),
  [Digital Curb](https://data.sf.gov/api/views/wntw-x37e.json),
  [Continental Crosswalks](https://data.sf.gov/api/views/g9zy-srvv.json),
  [24hr Transit Only Lanes](https://data.sf.gov/api/views/u453-mbgq.json),
  [Street Tree Inventory](https://data.sf.gov/api/views/tkzw-k3nq.json),
  [SF Shoreline and Islands](https://data.sf.gov/api/views/txuc-3kzm.json),
  [Recreation and Parks Properties](https://data.sf.gov/api/views/gtr9-ntp6.json)
  and [Parcels – Active and Retired](https://data.sf.gov/api/views/acdm-wktn.json).
  The renderer uses only the boundary geometry of active parcels. All eight
  datasets list the [Open Data Commons Public Domain Dedication and License
  (PDDL 1.0)](https://opendatacommons.org/licenses/pddl/1-0/) in their metadata.
- NOAA National Geodetic Survey, [2025 San Francisco, Oakland and Richmond
  four-band mosaic](https://www.fisheries.noaa.gov/inport/item/75476),
  [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
- USDA-FSA Aerial Photography Field Office, [2022 California National Agriculture
  Imagery Program](https://www.fisheries.noaa.gov/inport/item/70527).
  These [public-domain aerial photographs](https://www.fpacbc.usda.gov/geospatial-services/customer-services)
  cover the gap near Castro beyond the NOAA survey.

The renderer uses `art/pilot/corridor-imagery.npz` for sampled vegetation,
color and brightness across the corridor and `art/pilot/park-survey.json`
for the Salesforce Park planting guide. The source photographs and survey
snapshots stay out of the app bundles. See the [aerial survey notes](art/pilot/IMAGERY.md)
and [municipal data notes](art/pilot/CITY.md).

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
  the Classic map folder and use the ODbL terms below.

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
