# Open-data map illustration

For the production map, start with [the corridor rebuild](CORRIDOR.md).
It covers the offline render, municipal parcel boundaries, aerial measurements,
custom landmarks and the masks used by the apps. The iOS Release bundle uses
only this map. Web and iOS Debug also offer Classic.

The studies below produced the material choices for two neighborhoods and
the illustration of Salesforce Park. Their preview images are local comparisons.
The apps load the finished corridor tiles, masks and night window data.

## Compare the scenes

From this directory, with Python 3.12 and uv installed, run

```sh
uv venv --python 3.12 .local/venv
source .local/venv/bin/activate
uv pip install -r requirements.txt
python render.py
python -m unittest -v test_pilot
```

Open `previews/rincon-comparison.png` and `previews/financial-comparison.png`.
The left side shows plain solids. The right side uses exactly the same geometry
with materials, windows, fittings, street trees and shadows. The standalone
1440 × 1080 illustrations and matching grayscale coverage masks are in
`previews/{name}.png` and `previews/{name}-windows.png`. White denotes glazing.
These masks cover visible panes only. They do not specify which ones are lit.

| Scene | Center | Survey returns retained | Stepped solids | Roof fittings |
| --- | --- | ---: | ---: | ---: |
| rincon, Main and Folsom | 37.78939, −122.39184 | 4,810,055 | 133 | 197 |
| financial, near California and Davis | 37.79375, −122.39835 | 6,522,563 | 162 | 209 |

Counts include surrounding blocks that can project into view. A tower with
setbacks has several solids. Inspect the joined Main Street segments, the
nearby open block and the curved towers in Rincon. In the Financial District,
check the long edges of the tallest façades and the cross streets behind them.

## Rebuild the inputs

The source records were retrieved December 14, 2026. The two snapshots are
the reproducible inputs for the renderer. To revisit the survey, run
`python fetch.py` with curl available, then `python survey.py`. This downloads
about 130 MB into the ignored `.local/data/` directory and rewrites both
snapshots. For fresh municipal data move that cache aside first. Review the
diff because live records and licenses can change. Sources and terms are in
[NOTICE.md](../../NOTICE.md#lidar-map).

1. Traverse the USGS San Francisco 2023 EPT hierarchy to depth 8. Project the
   EPSG:3857 coordinates into local east/north metres with a latitude correction.
   Aggregate maximum elevations on a 0.5 m grid, fill holes from the nearest
   return and subtract a smoothed class 2 ground surface.
2. Separate connected elevated regions into height modes. Trace simplified
   contours for each step with sufficient flat support. Smaller raised clusters
   inside a roof become low fittings. Coordinates in JSON are local metres.
   Each solid stores the component ID, height above ground and rings with the
   outer ring first. Fittings store base elevation, rise and four corners.
3. Use active DataSF street centerlines and the median distance to Digital Curb
   segments, deduplicated by zone. For unmatched split segments, try the parent
   ID then a typical width from the same street. Store the half width, one-way
   flag and centerline after each street name. Continental Crosswalks identifies
   intersections. The 24hr Transit Only Lanes query found no confirmed existing
   red lane within 165 m of either center. The pilot draws no red paint.
4. Project at a 225.3° heading with flat ground. Draw roads first. At each
   projected pixel the highest visible surface wins. Glazing follows that
   surface, including where a nearer tower obscures another. Shadows and tree
   crowns are stylized. A fixed seed keeps tree variation repeatable.

## Limits of the neighborhood studies

The 2023 survey omits later construction. Sparse returns, tree crowns and
structures under 6 m can leave gaps or produce false edges. The open block
in Rincon is generic paving. Materials, floor counts, window spacing, lane
counts, stripe positions and the arms of each marked crossing are illustrative.
The lane dataset does not establish every local paint rule. These two scenes
do not exercise an existing red transit lane, rail yard, waterfront or hill.

The [corridor renderer](CORRIDOR.md#how-the-illustration-works) adds
the waterfront, bridges, parks and civic landmarks. It uses [aerial survey
samples](IMAGERY.md) to vary vegetation and building colors across blocks.

## Salesforce Park study

After installing the pilot dependencies, run these commands from `art/pilot`.

```sh
python snapshot.py restore
python salesforce.py
python -m unittest -v test_salesforce
```

Open [park.html](park.html) and drag across the illustration. It compares the
standard survey renderer with the pilot at the same camera and scale. Both
1600 × 2432 renders use the corridor grid and depth test. The pilot draws a
continuous roof above the streets, removes spurious roof fittings, and tapers
the tower to its surveyed crown. The surrounding buildings still determine
which surfaces are visible. It writes previews only. Neither app loads them.

The [NOAA 2025 aerial survey](https://www.fisheries.noaa.gov/inport/item/75476)
is the reference for the rooftop loop, lawns, plaza, skylights and bus ramp.
A 20 × 160 grid in `park-survey.json` records vegetation coverage derived from
red and near-infrared samples. The renderer uses it to vary planting and
color. The paths, furniture, trees and façade are illustrated. Shadow and
roof displacement in the aerial make individual tree locations uncertain.
The tower stays anchored to the USGS footprint. These previews show daylight.
The full corridor render uses the same park and tower geometry to regenerate
the tiles, visibility mask and night window locations together.

To refresh or inspect the reference, run `uv run park_imagery.py` followed
by `uv run park_survey.py`. The first downloads the source window, checks its
SHA-256, and writes a four-band GeoTIFF, RGB preview and metadata to `.local`.
The second rebuilds the small planting grid. The viewer includes the original
aerial when available. The art can be rendered offline without these downloads.
