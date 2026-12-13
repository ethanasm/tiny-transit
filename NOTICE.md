# What the license covers

The MIT license in [`LICENSE`](LICENSE) covers the code in this repository
and the artwork drawn for it. It does not cover the map art or the transit
and street data listed below, which belong to others and are included only
so the project builds and runs.

## Covered by the MIT license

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

## Not covered by the MIT license

### The map art

`web/public/map/` and everything derived from it: the copy the iPhone app
bundles at build time, any later versions of the tiles, and the parts of
the screenshots in `web/screenshots/` and `ios/screenshots/` that show the
map.

The map was made by redrawing Google Earth 3D views with an image model and
stitching the results. The base imagery is Google's and its data
providers'. The art is not the author's to license, and this repository
grants no rights to it. Credit: Google Earth.

### OpenStreetMap data

- `tools/osm/cache/overpass.json`, a saved Overpass API response.
- `shared/data/lanes.json`, the lanes and signals built from it.

© OpenStreetMap contributors. This data is available under the
[Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/),
and `lanes.json`, as a database derived from it, is available under the
ODbL too. See <https://www.openstreetmap.org/copyright>.

### Transit data from 511.org and BART

- `shared/data/static.json` and `shared/data/trip-index.json`, built from
  the Muni GTFS feed (via 511.org) and the BART GTFS feed.
- `worker/test/fixtures/*.pb`, recorded GTFS-Realtime feeds from 511.org
  (Muni) and BART.
- Files built from those recordings: `shared/fixtures/snapshot.recorded.json`,
  `web/src/test/metro-live.json` and the golden test files in
  `shared/fixtures/golden/`.

This data stays under its providers' terms and is not relicensed here:

- Muni data is provided by [511.org](https://511.org) under the 511 Data
  Disseminator Agreement.
- BART data is provided by [BART](https://www.bart.gov/schedules/developers)
  under the BART Developer License Agreement.

To reuse the data, get it from the providers under your own agreement with
them (a 511 API token comes with that agreement) rather than copying it from
this repository.
