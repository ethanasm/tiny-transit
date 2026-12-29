# LiDAR map

The renderer draws San Francisco on a 14,443 × 25,253 pixel canvas. The apps
use the same coordinates for vehicles, the camera and the art. The renderer
reads the projection, tile grid and coverage rectangles from
`web/public/lidar/manifest.json` and `web/public/lidar/extent.json`. It draws
every surface and computes both masks and night windows from open survey data
and the illustration itself.

The renderer uses all `rects` for survey coverage. The apps clip those
rectangles at `maxVisibleX` so the fog, camera and vehicles share one
straight right edge through the waterfront. The Broadway extension remains
in the survey and transit data.

Web, iOS, TestFlight and App Store builds all use the same illustrated map in `web/public/lidar/`.

## Rebuild the checked-in tiles

From `art/pilot/`, set up Python 3.12 with [uv](https://docs.astral.sh/uv/)
and the pinned requirements. `aerial.py` needs network access once. It
downloads the public aerial survey, checks its SHA-256 and keeps about 2 GB in
the ignored `.local/full/`. The render itself then works offline.

```sh
uv venv --python 3.12 .local/venv
source .local/venv/bin/activate
uv pip install -r requirements.txt
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1
export VECLIB_MAXIMUM_THREADS=1 NUMEXPR_NUM_THREADS=1 OPENCV_FOR_THREADS_NUM=1
nice -n 12 python snapshot.py restore
nice -n 12 python aerial.py
nice -n 12 python tile_lidar.py
nice -n 12 python -m unittest -v
```

`snapshot.py restore` replaces the local street, freeway and building geometry
in `.local/` with the contents of `corridor.json.gz`. Its `scene` holds the
finished buildings with each roof's place in the aerial survey, measured wall
color, year built and use, and the surveyed tree crowns. Its `solids` are the
raw elevation contours, which the All SF renderer and `outlines.py` read. The renderer reads the
remaining inputs directly from this directory.

| Input | Use |
| --- | --- |
| `parcels.json.gz` | Active DataSF lot boundaries for houses missing from the survey |
| `corridor-imagery.npz` | Vegetation samples that tell trees from buildings |
| `park-survey.json` | Finer planting guide for Salesforce Park |

`tile_lidar.py` renders up to four blocks at once. Each 1,024 × 1,024 px
block renders at twice the resolution, with 112 px of padding for trees, shadows,
outlines and window detection. The lossless blocks in `.local/full/` feed a
final pass that writes 1,929 JPEG tiles at three zoom levels, water and
occlusion masks at one sample per 4 × 4 map pixels, and a sparse window list.
Use `python tile_lidar.py --pack` only when all the intermediate blocks already
match the current renderer and inputs.

## How the illustration works

`terrain.py` bins USGS returns in half-metre cells, subtracts a smoothed ground
surface and traces connected roof steps. `decks.py` excludes freeway decks
from roof extraction and draws the roads on the vehicle grid.

`outlines.py` replaces the ragged elevation contours with the walls in DataSF's
Building Footprints wherever the 2023 returns still show a building of about
that height, and splits each one into roof levels along its own axes. Newer
buildings keep their contour, squared to its main axis. Green, uneven returns
become tree crowns instead of buildings.

`aerial.py` lines the aerial photographs up with the roofs. The NOAA mosaic is
not a true orthophoto, so a roof is displaced in proportion to its height. The
script finds that lean from the outline's edges, uses tall buildings to predict
it for low ones, and records which roof each half metre of the photograph
shows. `surfaces.py` samples the result. Winter shadow is turned to grey, and
anything hidden behind a taller building takes the roof's own median color.

`scene.py` assembles a block. `illustration.py` paints roofs, courtyards, piers
and parks from the survey and draws the streets, façades and tree crowns.
Façades follow the assessor's year and use, tinted with the wall color that the
photograph shows on the leaning side of the building. The streets stay drawn,
without photographed cars, so that live vehicles read clearly. The median and
kerbs of King Street and the Embarcadero are plain paving for the same reason.
The levels of one tower share the materials of its main shaft. The All SF map
has its own building ids and keeps its generated façades (`art/sf/shaders.py`). `tile_lidar.py`
brightens the finished picture for phone size, except open water and the blank
ground off the map, which the page matches by exact color.
`blocks.py` tests buildings and rooftop fittings against visible heights.
Custom drawings share the same projection.

| Module | Landmarks |
| --- | --- |
| `ferry.py` | Ferry Building clock, arcades, skylight and tapered tower |
| `salesforce.py` | Salesforce Park, the Transit Center façade and bus ramp, and Salesforce Tower |
| `plazas.py` | City Hall, Civic Center Plaza, Union Square and Yerba Buena Gardens |
| `bay_bridge.py` | Western Bay Bridge approach, anchorage, cables and steel tower on the DataSF upper deck |
| `ballpark.py` | Oracle Park field, seating bowl, scoreboard and lights |
| `ballpark_waterfront.py` | South Beach Harbor promenade, park paths, parking access and illustrated boats at the mapped slips |
| `king.py` | Divided King Street and the curve onto the Embarcadero beside the park |

The renderer removes moving water under visible structures and samples
visible panes for night lighting. The one-byte occlusion mask saturates at
255 m. The bridge keeps the upper roadway clear in that mask so suspended
steel does not hide traffic. Each pane belongs to the block containing its
center.

## Refresh source data

These optional steps need network access and can change the illustration.
The December 2026 elevation snapshot used 3,950 EPT nodes from the 2023 USGS
San Francisco survey through depth 8 and retained 150,349,656 returns,
including surrounding context. To refresh the cached municipal and elevation
records, move `.local/data/` aside first.

```sh
nice -n 12 python city_data.py
nice -n 12 python decks.py
nice -n 12 python lidar.py
nice -n 12 python terrain.py
nice -n 12 python outlines.py
nice -n 12 python aerial.py --align
nice -n 12 python snapshot.py freeze
```

The following inputs have their own snapshots. Refresh only the ones you
want to change, then rerun the tile build and tests above.

```sh
python parcels.py
uv run corridor_imagery.py
uv run park_imagery.py
uv run park_survey.py
```

`parcels.py` queries only the shape of active records in [DataSF Parcels –
Active and Retired](https://data.sf.gov/api/views/acdm-wktn.json). It saves
simplified lot outlines without addresses or ownership fields.
`corridor_imagery.py` checks the source digest and samples the 2025 NOAA survey,
using 2022 USDA imagery near Castro where NOAA coverage ends. The last two
commands refresh the separate Salesforce Park reference and planting guide.
See [municipal records](CITY.md), [aerial survey details](IMAGERY.md),
[park study](README.md#salesforce-park-study) and [licenses](../../NOTICE.md#lidar-map).

## Illustrated details

The Embarcadero and King Street use one continuous median with two parallel
carriageways. `king.py` reads the smoothed N alignment in
`shared/data/static.json`. Regenerate the street shapes before rendering
when changing the alignment. The road width is an illustration choice.
`central.py` raises the Central Freeway over the cross streets and brings
the deck down to street level at Market and Octavia. Its 15 m height is
illustrative. The I-80 decks,
Fremont ramps and elevated busway follow the survey grid in `freeways.py`.
`caltrain.py` draws the station, platforms and parked trains at Fourth and
King. These trains are scenery and do not report arrivals.

In the west, `west.py` fills gaps on residential lots with inferred buildings
and adds the Davies campus, supermarket, parking and schoolyard. Building
heights, parking stalls, skylights and window trim are illustrative.

## Review

The tests decode every tile and check the projection, masks, windows,
landmark placement and road clearance. To measure how much of each street
route passes behind elevated surfaces, run the Pillow audit. It excludes
samples outside the drawn corridor.

```sh
nice -n 12 python route_stats.py ../../web/public/lidar ../..
```

Inspect the bridge, waterfront, Market Street junctions and park edges at
multiple zooms and under both day and night lighting. Materials, trees,
lane markings, window patterns and structural details are illustrative. The
surveys cover different years. Low roofs can be missed, and a roof in deep
shadow or behind a taller building shows less detail. West of about Church
Street the USDA photographs are 60 cm rather than 25 cm, so roofs are softer.

## Browser overview

The last step of `tile_lidar.py` builds a small WebP from the coarsest tiles.
Run `python overview.py` to refresh just the preview and its projection in
`web/src/map/`. Commit both outputs with the tiles. The browser uses the
preview only on the matching grid, until individual tiles arrive. The
iPhone app already bundles all zoom levels.
