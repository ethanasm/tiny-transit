# Rights and third-party material

## This repository's own code and artwork

Copyright © 2026 Ethan Smith. The [PolyForm Shield License
1.0.0](LICENSE) covers the project's original contributions listed below. In
short, it allows any use except providing a product that competes with Tiny
Transit or with another product the owner makes from this code; the license
text decides. Third-party materials, generated third-party declarations,
datasets and trademarks retain their own terms.

- All source code: TypeScript, Swift, Python, shell, workflows, tests and
  build scripts.
- The documentation.
- Original illustration work on both maps, including custom landmarks.
  The underlying survey data retains its own terms.
- The vehicle sprites (`web/public/sprites/` and the PNG renders in
  `ios/TinyTransit/Assets.xcassets/Sprites/`), drawn in code by
  `art/draw_vehicles.py`.
- The logo and app icons (`tools/icons/icon.svg` and its renders in
  `web/public/icons/`, `web/public/favicon.svg`,
  `web/public/front/mark.svg` and
  `ios/TinyTransit/Assets.xcassets/AppIcon.appiconset/`).
- Hand-made sample fixtures: `shared/fixtures/static.sample.json` and
  `shared/fixtures/snapshot.sample.json`.

The pictures of downtown behind a shared ride's page (`web/src/ride/*.webp`) are
the project's own concept art, generated with Google Gemini. They aren't photographs
or survey data, and details differ from the real city.

BART and Muni are trademarks of the San Francisco Bay Area Rapid Transit
District and the San Francisco Municipal Transportation Agency. They are
used here only to say which vehicles are shown. This project is not
affiliated with or endorsed by either agency, 511.org or the Metropolitan
Transportation Commission. No agency logos are used.

Caltrain is operated by the Peninsula Corridor Joint Powers Board. The
name identifies its service. The independently drawn cab car uses no
agency logo or endorsement.

## Software in the iPhone app

- [RevenueCat SDK](https://github.com/RevenueCat/purchases-ios), Copyright (c) 2024
  RevenueCat, Inc., under the [MIT License](https://github.com/RevenueCat/purchases-ios/blob/main/LICENSE).
- The Google logo on the sign-in button is a trademark of Google LLC, used as its
  [sign-in branding guidelines](https://developers.google.com/identity/branding-guidelines) ask.

## Font on the web page

- [Hanken Grotesk](https://github.com/marcologous/hanken-grotesk), Copyright 2021 The Hanken
  Grotesk Project Authors, under the [SIL Open Font License 1.1](web/public/fonts/hanken-grotesk-LICENSE.txt).
  `web/public/fonts/hanken-grotesk.woff2` is cut down to Latin letters and weights 300 to 600,
  from the `@fontsource-variable/hanken-grotesk` 6.0.2 package.
  `web/src/home/hanken-grotesk-wide.woff2` is the same font with weights 500 to 850, from
  [Google Fonts](https://github.com/google/fonts/tree/main/ofl/hankengrotesk).

## Map sources and third-party material

### All SF

The [city renderer](art/sf/README.md) generates the art in
`web/public/sf/` and the sampled heights in `worker/src/sf-elevation.json`.
The [All SF planner](tools/city/network.py) reuses those heights, the 511 rail
paths and stops, and DataSF's [street centerlines](https://data.sf.gov/d/3psu-pn9h)
and [land boundary](https://data.sf.gov/d/txuc-3kzm) for on-device search
and walking routes in `shared/data/city-network.json`.

- City and County of San Francisco, DataSF. [Building Footprints](https://data.sf.gov/api/views/ynuv-fyni.json)
  and the street, curb, crossing, transit lane, park, parcel, shoreline and
  street tree surveys listed below. [PDDL 1.0](https://opendatacommons.org/licenses/pddl/1-0/).
- [Mapzen Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/),
  [source credits](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
  United States 3DEP and global GMTED2010 and SRTM terrain data courtesy of
  the U.S. Geological Survey. Global ETOPO1 terrain data from NOAA.
- U.S. Census Bureau, [TIGER/Line area water](https://www2.census.gov/geo/tiger/TIGER2025/AREAWATER/tl_2025_06075_areawater.zip)
  and [county outlines](https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html).
- © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
  Parking, pitches, gardens, water, rail and green space from the
  [Overpass query](art/sf/survey.ql) are under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
  The renderer draws these features directly from the extract. Paths, infill
  buildings, rail, reservoirs, recreation, freeways, adjacent streets and
  the Marin Headlands coastline, cliffs, reefs and exposed rock use
  the [BBBike San Francisco extract](https://download.bbbike.org/osm/bbbike/SanFrancisco/)
  under the same terms. The [Caltrain approach](art/sf/rail.py) in
  `web/public/sf/rail.json` follows the yard tracks in this extract.
- USDA-FSA Aerial Photography Field Office, [California NAIP, May 18–19,
  2022](https://www.fisheries.noaa.gov/inport/item/70527). The renderer paints
  roofs, yards, parks and lots from these public-domain photographs and uses
  their near-infrared band to place trees. The city map also reuses the
  Market Street building survey and landmark designs credited below.
- DataSF, [Assessor Historical Secured Property Tax Rolls](https://data.sf.gov/d/wv5m-vpq2),
  2025 roll, for the year built and use behind each façade. PDDL 1.0.
- `web/public/sf/rail.json` and `web/public/sf/bus.json` contain projected
  routes and stops from 511.org (Muni, Caltrain and Golden Gate Transit) and
  BART under the transit terms below, and from SamTrans
  under the terms in the regional routes entry below. The destination lookup in
  `worker/src/sf-headsigns.json` uses Muni and Caltrain schedules from 511.org.
  The city vehicle endpoint also uses 511.org for Muni arrival predictions and
  for Golden Gate Transit and SamTrans positions.
- `worker/src/caltrain-departures.json` lists when each southbound train is due
  at 4th & King and 22nd Street, from [Caltrain's GTFS feed](https://data.trilliumtransit.com/gtfs/caltrain-ca-us/caltrain-ca-us.zip)
  for January 31, 2026 to January 31, 2027, under the
  [Developer License Agreement](https://www.caltrain.com/developer-resources) of
  the Peninsula Corridor Joint Powers Board, which keeps its rights in the data.
  Tiny Transit doesn't use its logo and has no affiliation with or endorsement
  from it.
- `worker/src/sf-muni-stops.json` and `worker/src/sf-bus-stops.json` pair Muni
  stop codes with the rail and bus stops above, also from 511.org.
- Muni bus stops in `web/public/sf/bus.json` are ordered and projected from
  511.org's Muni feed for December 5, 2026 to January 29, 2027, with some names
  corrected. The data originates with SFMTA, whose own license asks for this
  notice, kept here and in both apps:

  > Reproduced with permission granted by the City and County of San Francisco.
  > The information has been provided by means of a nonexclusive, limited, and
  > revocable license granted by the City and County of San Francisco.
  >
  > The City and County of San Francisco does not guarantee the accuracy,
  > adequacy, completeness or usefulness of any information. The City and County
  > of San Francisco provides this information "as is," without warranty of any
  > kind, express or implied, including but not limited to warranties of
  > merchantability or fitness for a particular purpose, and assumes no
  > responsibility for anyone's use of the information.
- `shared/data/city-timetable.json` and `worker/src/muni-schedule.json` hold
  the times of Muni's vehicles for the same dates, from the same 511.org feed and
  under the same notice.
- `shared/data/rail-timetable.json` holds the times at stops on the map of
  Muni's trains, streetcars and cable cars, from that 511.org feed and under the
  same notice, of BART's trains for January 2 to August 8, 2027, from the two
  [BART GTFS feeds](https://www.bart.gov/schedules/developers/gtfs) that cover those dates, under the
  transit terms below, and of Caltrain's for January 31, 2026 to January 31,
  2027, from its GTFS feed above and under the same agreement.
- Regional route paths and ordered passenger stops in `web/public/sf/bus.json`
  are clipped to the map and projected from 511.org's Golden Gate Transit feed
  for September 13, 2026 to January 9, 2027 and [SamTrans GTFS](https://www.samtrans.com/developer).
  The Golden Gate Bridge, Highway and Transportation District retains its rights
  in its schedule data. SamTrans data belongs to the San Mateo County Transit
  District and is provided under its [Developer License Agreement](https://www.samtrans.com/developer).
  Agency names identify services. Tiny Transit uses its own illustrations
  and has no affiliation with or endorsement from either district.


The website's front page draws this map's land and lines, and vehicles from the recorded
demo, from the same sources: `web/public/front/`, made by `tools/front/lights.py`.

### LiDAR map

The [corridor renderer](art/pilot/CORRIDOR.md) generates the illustration,
masks and night windows in `web/public/lidar/` from open survey data.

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
  The renderer uses only the boundary geometry of active parcels.
  [Building Footprints](https://data.sf.gov/api/views/ynuv-fyni.json) supply
  the walls, and the [Assessor Historical Secured Property Tax Rolls](https://data.sf.gov/api/views/wv5m-vpq2.json)
  supply only the year built and class of use. All ten datasets list the [Open Data Commons Public Domain Dedication and License
  (PDDL 1.0)](https://opendatacommons.org/licenses/pddl/1-0/) in their metadata.
- NOAA National Geodetic Survey, [2025 San Francisco, Oakland and Richmond
  four-band mosaic](https://www.fisheries.noaa.gov/inport/item/75476),
  [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
- USDA-FSA Aerial Photography Field Office, [2022 California National Agriculture
  Imagery Program](https://www.fisheries.noaa.gov/inport/item/70527).
  These [public-domain aerial photographs](https://www.fpacbc.usda.gov/geospatial-services/customer-services)
  cover the gap near Castro beyond the NOAA survey.

The roofs, courtyards, piers and parks in the map tiles are adapted from the
NOAA and USDA photographs, realigned to each building and recolored.
The renderer uses `art/pilot/corridor-imagery.npz` for sampled vegetation and `art/pilot/park-survey.json`
for the Salesforce Park planting guide. The original photograph files and survey
snapshots stay out of the repository and the app bundles. See the [aerial survey notes](art/pilot/IMAGERY.md)
and [municipal data notes](art/pilot/CITY.md).

### OpenStreetMap data

- `shared/data/market-stations.json`, schematic station outlines and mapped
  entrances derived from OpenStreetMap platforms, corridors, stairs, station buildings and
  subway entrance nodes via [Overpass](https://overpass-api.de/), and
  `shared/data/city-stations.json`, the same placed on the All SF map. A few street positions
  come from the BART GTFS feed below. The approximate
  Church elevator position also uses the [2100 Market Street plan](https://commissions.sfplanning.org/cpcpackets/2019-020070CUA.pdf#page=21),
  and Castro's Harvey Milk Plaza elevator the [SFMTA project page](https://www.sfmta.com/projects/castro-station-accessibility-improvements-project).
  The [511 station maps](https://511.org/) were used to check the exit letters and layouts; no artwork comes from them.
- `tools/osm/cache/overpass.json`, a saved Overpass API response.
- `shared/data/lanes.json`, the lanes and signals built from it.
- `tools/osm/cache/routes.json`, a saved and trimmed Overpass API response
  (roads and rails along the Muni street routes).
- `shared/data/market-streets.json`, Market cross streets extracted from `routes.json`.
- The street route shapes in `shared/data/static.json`, which are the GTFS
  shapes map-matched to those roads and rails.
- The Caltrain approach to 4th & King in `web/public/sf/rail.json`, drawn through the yard tracks
  in the BBBike extract, and the copy of it in `shared/data/city-network.json`.

© OpenStreetMap contributors. This data is available under the
[Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/),
and `lanes.json`, `market-stations.json`, `city-stations.json`, `market-streets.json`,
the street route shapes and that Caltrain approach, as data derived from it, are
available under the ODbL too. See <https://www.openstreetmap.org/copyright>.

### Transit data from 511.org and BART, and the weather

- The street positions of three exits in `shared/data/market-stations.json`, from the
  entrances in the BART GTFS feed.
- `shared/data/static.json` and `shared/data/trip-index.json`, built from
  the Muni GTFS feed (via 511.org) and the BART GTFS feed.
- `worker/test/fixtures/*.pb`, recorded GTFS-Realtime feeds from 511.org
  (Muni) and BART.
- Files built from those recordings: `shared/fixtures/snapshot.recorded.json`,
  `web/src/test/metro-live.json` and the golden test files in
  `shared/fixtures/golden/`.

This data stays under its providers' terms:

- Muni and Caltrain data, Golden Gate Transit routes and stops, and regional
  bus positions are provided by [511.org](https://511.org) under the [511 Data
  Disseminator Agreement](https://511.org/media/6658/show).
- BART train lengths and elevator outages come from its
  [API](https://www.bart.gov/schedules/developers/api), under the same license.
- BART data is provided by [BART](https://www.bart.gov/schedules/developers)
  under the [BART Developer License Agreement](https://www.bart.gov/schedules/developers/developer-license-agreement).

- Neighborhood forecasts come from the [National Weather Service](https://www.weather.gov/documentation/services-web-api).
  They are in the [public domain](https://www.weather.gov/disclaimer). `worker/test/fixtures/weather-grid.json`
  is one of them, cut down. This project isn't affiliated with or endorsed by the Weather Service or NOAA.

To reuse the data, get it from the providers under your own agreement with
them (a 511 API token comes with that agreement) rather than copying it from
this repository.
