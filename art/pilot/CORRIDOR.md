# LiDAR map

The optional illustration in `web/public/lidar/` covers the same 14,443 × 25,253
pixel canvas as the classic map. The renderer reads only the app's numerical
projection, grid and coverage rectangles from `map/manifest.json` and
`map/extent.json`. All painted surfaces and three masks come from the open
survey and the illustration. The clients can keep their camera and vehicle
coordinates when switching maps.

## Rebuild the checked-in tiles

Use Python 3.12 with the dependencies in `requirements.txt`. From this
directory, after activating the pilot environment, run

```sh
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1
export VECLIB_MAXIMUM_THREADS=1 NUMEXPR_NUM_THREADS=1 OPENCV_FOR_THREADS_NUM=1
nice -n 12 python snapshot.py restore
nice -n 12 python tile_lidar.py
nice -n 12 python -m unittest -v
```

Restore replaces the local derived geometry in `.local/`. The compressed
snapshot contains only those inputs. The raw point cloud and municipal query
cache stay out of Git. Rendering uses three single-threaded processes at most.
Each draws a 1,024 px square at twice the resolution, including an extra
112 px border for shadows, outlines, trees and window detection. The temporary
lossless blocks are in `.local/full/`. The final pass makes three JPEG levels,
4 px water and occlusion grids, and the sparse window list.

## Refresh the survey

This is optional and uses the network. To refresh older cached data, first
move `.local/data/` aside. Keep the thread settings above and run the steps in
order. DataSF updates continuously, so a refresh can change the scene.

```sh
nice -n 12 python city_data.py
nice -n 12 python decks.py
nice -n 12 python lidar.py
nice -n 12 python terrain.py
nice -n 12 python snapshot.py freeze
nice -n 12 python tile_lidar.py
nice -n 12 python -m unittest -v
```

The December 2026 build sampled 3,950 EPT nodes from the USGS 2023 San
Francisco collection through depth 8. It retained 150,349,656 returns,
including surrounding context. See [source credits](../../NOTICE.md#open-data-illustration-pilot)
and [DataSF processing notes](CITY.md).

- `terrain.py` bins returns in half-metre cells. It subtracts a smoothed ground
  surface in overlapping bands. Patches of elevated foliage can resemble
  roofs, so small candidates need locally flat support. The connected component
  pass runs across the entire survey before roof steps are simplified.
- `decks.py` uses active freeway records from the same DataSF Streets dataset,
  including bridge and ramp centerlines. It cuts roads out of the building
  candidates and draws the decks at the app's ground projection. Widths and
  paint are illustrative. Grade-separated transit is still on the app grid.
- `blocks.py` draws roof contours, glazing and visible walls with a height
  buffer. Fitting shadows stay on the host roof. Their caps and vertical
  surfaces are depth-tested independently. The two pilot scenes supply
  material choices where height and geometry match. `ferry.py` adds the
  Ferry Building clock, arcade and roof taper at the observed survey envelope.
- `tile_lidar.py` uses the same visible surfaces for building heights,
  pane placement and water cutouts. Heights above 255 m saturate in the
  one-byte visibility mask. Each pane is assigned to the block containing
  its center. The window index describes a sample of visible panes for lights.

## Review

The tests decode every tile, verify matching map grids, check window ownership
and occlusion, and exercise rooftop depth and roadway clearance. To measure
how much of each street route passes behind elevated surfaces, run the
Pillow-based audit below. It excludes samples outside the drawn corridor,
including fog inside the rectangular canvas.

```sh
nice -n 12 python ../pipeline/route_stats.py ../../web/public/lidar ../..
```

Inspect the Bay Bridge and Market Street junctions as well as the two pilot
scenes at multiple zooms. Facade colours, window spacing, trees and equipment
are stylized. Attached houses can merge, and extraction can miss low structures
or mistake clusters of vegetation for solid roofs. The 2023 survey predates
later construction. Exact curb geometry, individual lane markings and rail
alignments are not surveyed in the illustration. Live vehicles, labels and
lighting are client concerns.
