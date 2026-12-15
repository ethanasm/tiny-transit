# art

Offline tools that make the map art and vehicle sprites. Nothing here runs in the app or in CI.

- `draw_vehicles.py`: hand-drawn vector trains and buses at the map's camera angle.
- `pipeline/`: turns Google Earth captures of the Market Street corridor into the illustrated map in
  `web/public/map/` (tiles plus `manifest.json`).

## Map pipeline

The map is 45 Google Earth frames (heading 225.3, tilt 45, range 3740 m, 3136x3300 viewport): a spine of
15 frames down Market (`c00` Embarcadero to `c14` Castro) and a column of 15 on each side, 270 m to the
left (`L00`..`L14`) and right (`R00`..`R14`). Each frame is cut into 5x5 overlapping 896 px tiles, every
tile is redrawn by a local image model (FLUX.2 klein 4B through mflux), and the drawn tiles are joined
back into one picture.

Six more frames cover the waterfront: three along the Embarcadero from the Ferry Building north
(`W0`..`W2`) and three south past Rincon Park to the Bay Bridge (`E0`..`E2`), so the map is T-shaped.
The model has no idea that a flat dark teal is water and fills the bay with houses and parking lots, so
for these frames `water_frame.py` finds the open water in the photo by its colour, paints it flat before
the model sees it (tiles that are all water are not drawn at all), and paints it flat again after the
seams are healed. Tiles and heal windows that show water get `p_waterfront.txt`, which tells the model
to keep the flat blue as water; the rest get the usual prompt, because on land the water prompt turns
blue tennis courts and pale plazas into ponds. After painting, piers the model drew as water (concrete in
the photo) are put back as flat concrete, and grass it drew on boat wakes becomes water. The page
animates the water over the flat colour, from `water.png`.

Run everything from a work folder outside the repo (the images are several GB). Scripts read and write
`spine/`, `side/` and `map/` under the current folder. The capture lists this map was made from (camera
position, heading, tilt and range per frame; the georef fit and `dem.py` read them) are in
`art/pipeline/spine/captures.json` and, in `art/pipeline/side/`, `captures.json`, `captures_wf.json`,
`captures_ext.json` (the waterfront ends) and `captures_soma.json`: copy both folders into the work folder first.

| Step | Script | Writes |
|:-----|:-------|:-------|
| Capture | `node capture.cjs spine/captures.json` (and `side/captures.json`) | `*/cap/cap_*.png` |
| Draw the spine | `run_spine.py` | `spine/cNN/tile_RC.png`, `art.png` |
| Draw the sides | `run_side.py` | `side/XNN/...` |
| Draw the waterfront | `SIDE_WATER=1 DRAW_PROMPT=p_waterfront.txt SIDE_CAPS=side/captures_wf.json run_side.py` | `side/W0`..`E2/...`, each with `water.png` |
| Heal seams inside a frame | `heal.py FRAME_DIR [--edges]` | `FRAME_DIR/art_healed.png` |
| Heights | `dem.py` | `map/dem.json` (USGS 3DEP point service, 80 m grid) |
| Place frames | `positions.py [OUT.json] [CAPTURES.json ...] [--fixed LAYOUT.json] [--only NAMES]` | `map/layout.json` |
| Fix visible seams in a frame | `side/fixes/NAME.sh` (see `side/fixes/README.md`): `seam_score.py`, `recut_spots.py`, `heal_spots.py`, `lane_trim.py`, `hand_fix.py`, `heal_mask.py`, `keep_trees.py` | `side/NAME/art_healed.png`, in place |
| Join frames | `[BASE_KEEP=N] compose.py map/layout.json map/join [--base OLD_JOIN]` | `map/join/joined.png` |
| Join the side columns | `side_join.py OLD_JOIN NEW_JOIN [BAND ...]` | `NEW_JOIN/joined.png`, five bands of three rows of frames |
| Model heal of one spot on a finished join | `join_spot.py JOIN MAP MX,MY [R]` | redraws the 896 px window round map px `MX,MY` and cuts it in over a disk, in place (cached in `JOIN/spots/`) |
| Fix a bad patch | `[MAP_OFFSET=ox,oy] [REDRAW_PROMPT=p.txt] redraw_region.py JOIN PHOTO_JOIN MAP x0 y0 x1 y1 NAME` | redraws a map rectangle from the photo, in place |
| Erase a stray stroke | `erase_stroke.py JOIN/joined.png x0 y0 x1 y1 [...]` | fills thin straight red strokes over buildings in canvas boxes, in place |
| Clear trees off a road | `clear_road_trees.py photo\|flat\|merge ...` (see its docstring), `church_strip.py`, `octavia_keep.py` | the input for `redraw_region.py` with `p_market_road.txt` (the photo, or the art, with the roadway trees removed), and the art with only those trees taken from the redraw |
| Clear floats off a shore | `clear_floats.py JOINED.png OUT.png x0 y0 x1 y1 [RADIUS [EDGES]]`, `ferry_fix.py JOINED.png` | gangways, pontoons, pier stubs and moored boats become flat water; `ferry_fix.py`'s numbers belong to today's waterfront join |
| Georeference and tile | `final.py map/join map/out [--F 0.6] [--q 72] [--k fit\|NUMBER] [--layout L.json] [--shape rect\|hull] [--rects N] [--least F]` | `map/out/manifest.json`, `z0..z2/`, `geom.json`, `extent.json` (hull) |
| Buildings | `osm_buildings.py map/out` | `map/osm_buildings/buildings.json` (OSM, one Overpass call) |
| Occlusion mask | `occlusion.py map/out map/osm_buildings/buildings.json` (adds the drawn buildings OSM lacks, listed in the script) | `map/out/occlusion.png`, `occlusion.json` |
| Water mask | `water.py map/out` | `map/out/water.png`, `water.json` |
| Check | `georef_check.py`, `overlay_routes.py`, `route_stats.py`, `shape_check.py`, `overlay_st.py` | see below |
| Scratch checks | `align.py`, `lanefit.py` | road-mask alignment experiments; too noisy to quote, kept for the overlays |

Then copy `manifest.json`, `z0..z2/`, `occlusion.*`, `water.*` and `extent.json` from `map/out` over
`web/public/map/` (`geom.json` is for the pipeline only).

The waterfront map was added to the finished Market map rather than redrawn from scratch:
`positions.py` placed the six new frames with the 15 spine frames held fixed (`--fixed`), `compose.py
--base` joined them onto the bottom rows of the old join (`wf_join.py crop`, so the canvas stays small
while the model heals the joins), `wf_join.py merge` laid that bar over the full join, and `final.py
--k 6.53 --shape hull` tiled the result. `--k 6.53`
keeps the height factor the page uses (`kPxPerMetre`, 6.53 x 0.6); the fit also uses the planned side
columns' targets, as the first map did, so the georef is unchanged apart from the crop.

The side columns were added the same way, to the waterfront join (`map/wf_join`, the join the waterfront map
was tiled from): `side_join.py --fresh map/wf_join map/side_join` (all five bands; `BASE_KEEP` defaults to
300) takes three rows of side frames at a time (both columns), crops the finished join around them, runs
`compose.py --base` on the crop with `BASE_KEEP=300`, and lays the result back over the full join.
`BASE_KEEP` lets a new frame replace the base's art only within that many canvas px of the edge of the
base's art, so neither a join cut nor the model heal of the join can reach into Market or the waterfront,
and every fix already made there stays as it is. Before the join, each side frame had its visible seams
fixed by hand-chosen spots (`side/fixes/`): heal.py leaves about 27% of seam px as they were, which is right
where the tiles already agree but leaves a few shapes cut in half, tone washes, and red lanes that end on a
diagonal. The positions are `map/layout.json`'s, the same fit the spine and the georef use, so the georef's
linear part does not change; only the crop, and with it the map's size and the georef's offsets, does. The
shipped map was tiled with `final.py map/side_join map/out --layout map/layout_wf_full.json --shape hull --k
6.53 --rects 8 --least 0.0005`: the wider art has thin ragged edges, and the default of 4 rectangles left
strips of it up to 60 px wide outside `extent.json`.

The waterfront ends (X0 at Embarcadero & Brannan, X1 on toward 2nd & King, X2 at Embarcadero & Broadway)
were added to the side-columns join the same way. `positions.py map/layout_ext.json side/captures.json
side/captures_wf.json side/captures_ext.json --fixed map/layout_fixed_all.json` placed the three frames
with all 51 earlier frames held fixed (`layout_fixed_all.json` is `layout.json` and `layout_wf_pos.json`
together; the fixed frames moved 7e-5 px), and `LAYOUT=map/layout_ext.json JOIN_SKIP=0 side_join.py --fresh
map/side_join map/ext_join X0,X1 X2` joined them in two bands. `JOIN_SKIP=0` has the model heal every join
window: with the default, two windows whose cut scored as agreeing still showed a lawn cut on a diagonal
(X2 against the old bay end) and a red lane washing out (X0 against the arm). After that, `join_spot.py
map/ext_join map/ext_map 11300,24020 200` healed the lawn, and `ext_hand_fixes.py map/ext_join` recoloured the
lane (a model heal there turned it brown) and filled a flat grey rectangle the X2 frame left in open water
west of Pier 7. The map was tiled with the side columns' `final.py` command but `--rects 12`: the three new
areas take three of the rectangles, and with 8 the side columns' thin edge strips fell outside `extent.json`. The data's
`MAP_EXTENT` (`tools/gtfs/corridor.ts`) has a quad for each end, the `extent.json` rectangles unprojected
through the map's georef.

SoMa, from the old west edge of the waterfront arm across to 4th & King and up to Market, is 25 frames
(`side/captures_soma.json`, rows SA to SE from the top of the map down to the bay, columns 0 to 4 from left to right). They were
captured, cleaned with `untoast.py side/cap` (it paints over a Google Earth notice a fresh browser profile shows at
the top left of every capture) and drawn with `run_side.py`. `positions.py map/layout_soma_pos.json
side/captures.json side/captures_wf.json side/captures_ext.json side/captures_soma.json --fixed
map/layout_fixed_ext.json` placed them with `layout_ext.json`'s 54 frames held fixed; SD0 and SE0 are open water
with nothing to match, so they sit at their rows' spacing (`map/layout_soma.json`). Two frames needed hand work
first: `soma_fixes.py tiles side/SA0` redraws two tiles of SA0 with seed 7 and drops the heal windows over
them, `SIDE_WATER=1 DRAW_PROMPT=p_waterfront.txt SIDE_CAPS=side/captures_soma.json run_side.py SA0` heals the frame
again, and `soma_fixes.py paste side/SA0` redraws the Caltrain yard from the photo and repaints the T's red trackway at 4th & King, where the
model drew it broken and grey. `LAYOUT=map/layout_soma.json JOIN_SKIP=0 side_join.py --fresh map/ext_join
map/soma_join SA0,SA1,SA2,SA3,SA4`, then the same without `--fresh` for rows SB to SE, joined them a row at a
time. The model then filled open water between the bay frames with blocks of houses, and `soma_water.py
map/soma_join map/layout_soma.json side/captures_soma.json` paints the bay flat again from each frame's own water
mask.

The DEM did not reach SoMa (its grid stopped short of it and the heights there were extrapolated, off by up to
9 m), so `dem.py` now fetches the ground west to l = -1840 and stores the new points' heights below sea level (the
bay floor) as 0. Points fetched before keep their heights and their old rule (anything above -100 m kept), so the old art moves only where the new points change the
interpolation: a strip of the Brannan arm next to SoMa moved by up to 59 px, toward where the N's shape
says its track is. Tiling widened the map 1536 px to the west (three z0 tiles, so the old art's tiles keep
their pixels) without moving anything else: `final.py map/soma_join map/out --layout map/layout_soma.json
--shape hull --k 6.53 --href 13.244967 --match OLD_MANIFEST --pad-left 1536 --keep-rects OLD_EXTENT --rects
20 --least 0.0005`. `--href` pins the height the relief is flattened to (the median ground height moved with
the new DEM points, and it shifts every pixel), `--match` crops so the georef is the old one with x grown by
the pad, and `--keep-rects` keeps the old `extent.json` rectangles (shifted by the pad) so the quads
`MAP_EXTENT` pins to them stay put, and covers only the new art with new ones. Their sides must meet, or the page fogs over the
gap between them, so the floor is low enough to fill the thin strips beside the old rectangles; a small
rectangle that touches no new one is a sliver of the old art's ragged rim, which the last map left to the
fog, and is dropped (`--big`, default 0.003 of all the art outside the kept rectangles, the old rim included). The frames were drawn and the
joins healed with three model runs at once, which Ethan allowed for this work on 2026-12-13, with tighter
memory margins than the defaults; that is not a setting to reuse. Run one at a time, the default and the repo
rule, unless he says otherwise (see Running the model safely).

To fix a patch afterwards, work on the canvas the patch came from (`wf_bar` for the waterfront arm,
the spine join for Market) and merge and tile again. A map px maps to that canvas as `map / 0.6 +
offset`, give or take a few hundred rows where `final.py` moved ground for its height; the offset
follows from the `canvas.json` files, and `redraw_region.py` searches around it when `MAP_OFFSET` is
set. The model sometimes leaves a lane line running straight on across buildings; `erase_stroke.py`
removes such strokes in the boxes it is given and leaves wide red paint (lanes, plazas) alone.

Upper Market's medians have real trees, which the model draws faithfully, and the page runs the track over
them. `clear_road_trees.py` finds the trees whose canopy stands inside a box drawn over the roadway, with their
trunks and shadows, and builds the input for `redraw_region.py` with `REDRAW_PROMPT=p_market_road.txt`: `flat`
paints those trees road grey in a copy of the art, `photo` fills them from the road above and below in a copy
of the photo join (the input goes to `redraw_region.py` as `<dir>/joined.png`). `merge` then takes the redraw
only where a removed tree stood (its canopy, trunk and shadow, whole even past the box's edge), never takes a
tree the redraw drew, and leaves `SPARE` boxes alone; with `CARRY=1` (the default) it also keeps the art's paint
and carries runs of it through each tree, which on a busy median comes out patchy.

The blocks were made like this (map boxes for `redraw_region.py`, canvas boxes for the rest):

```bash
export REDRAW_PROMPT=p_market_road.txt MAP_OFFSET=-10853.7,200
# ART.png is the Market canvas (map/spine_join/joined.png) before any of this; keep a copy.
python clear_road_trees.py flat ART.png FLAT/joined.png 1563 8022 1756 10439
python clear_road_trees.py photo ART.png PHOTO.png CLEAN/joined.png 1649 13742 1760 14192   # PHOTO.png: the photo join
python redraw_region.py map/spine_join FLAT map/out 7450 4720 7566 6170 market_church       # Church to Duboce
python redraw_region.py map/spine_join CLEAN map/out 7502 8100 7568 8370 market_octavia     # Market & Octavia
# map/spine_join/joined.png now holds both redraws: call it REDRAWS.png, and put the art back from it
CARRY=0 SPARE="1600,9975,1712,10150" python clear_road_trees.py merge ART.png REDRAWS.png A.png 1563 8022 1756 10439
python church_strip.py A.png REDRAWS.png B.png          # the old median strips become the redraw's road too
python octavia_keep.py B.png REDRAWS.png OUT.png         # the redraw on the roadway, the art's plaza and brick
```

`OUT.png` is the Market canvas to merge and tile. `redraw_region.py` redraws in place, so each run must start
from the art; `CLEAN` and `FLAT` are directories holding only `joined.png`.

At Church the planter island south of the median keeps its trees (`SPARE`), and the lane markings where trees
stood are the redraw's. At Octavia a redraw from `flat` copied the grey patches and drew shadows with no trees,
and keeping the art with the trees filled in left smears; the photo redraw gives clean road, but it moved the
curb and paved the plaza, so `octavia_keep.py` takes it only on the roadway, keeps the art's plaza and brick and
the trees standing on them, and drops any tree the redraw invented. The median nose, its hedge planter and the
red curb beside it follow the redraw, because the curb they belonged to moved.

The waterfront ends at the Ferry Building: `ferry_fix.py` turns the ferry gates' pontoons and gangways, the
broken piers by the plaza, the narrow ferry piers to the south and the moored boats into flat water
(`clear_floats.py` decides by shape: thin things fall away and whatever is then cut off from the shore goes
too, while land the box clips at the edges given as shore stays if it runs along that edge, so a box edge never
cuts a promenade or a pier's lane). It keeps the Ferry Building's promenade, which a straight box would
clip, and patches what the shape test leaves: the south piers' stems, the dashes under the apron east of them,
the plaza's east seawall (main's curb redrawn across where the broken pier's ramp joined it), the gangway root
off the plaza's south-east corner, a curb on the ferry gates' landing, and the slip's shade. Its boxes and patches are pixels of today's waterfront join: it
checks the canvas size and a pixel of the Ferry Building's roof and stops on a mismatch, so after a new join,
find the places again.

### Checks

- `georef_check.py PHOTO_MAP ART_MAP K OUT`: build a photo map first (run `compose.py --no-model` and
  `final.py` on a layout whose `art` entries point at each frame's `raw.png`; same geometry as the art).
  It reports the georef error (OSM building roofs, extruded by their LiDAR heights, against photo
  edges) and how far the model moved things (art edges against photo edges).
- `overlay_routes.py MAP OUT.jpg lat,lon,label ...`: every street route shape and OSM lane over the
  art, cropped around the given points.
- `route_stats.py MAP REPO`: per line, how much of its route in the map is drawn over a building.
- `shape_check.py REPO`: how far the street shapes in `static.json` run from the OSM roads and rails they are snapped to (`tools/osm/cache/routes.json`).

### Occlusion mask

In this view a building h metres tall hides about 0.9 h metres of ground behind it (k is the fitted
value, 3.92 px per metre of height against 4.32 px per metre of ground along y), so cross streets and
parts of side streets are not visible in the art. `web/public/map/occlusion.png` says where: an 8-bit
grey image at 1/4 of the full map (`scale` 4), each level one metre, holding the height above ground
of the building surface drawn there (0 is open ground). For a point at (lat, lon) and height z
metres: `(x, y) = project(manifest, lat, lon)`, then `y -= z * kPxPerMetre`; it is behind a building
when `mask[floor(y / 4)][floor(x / 4)] > z`; a point outside the mask is not hidden. `occlusion.json` next to it carries `scale` and
`kPxPerMetre`. Heights are OSM `height`, else 3.2 m per `building:levels`, else 10 m; `min_height`
lifts skybridges off the street and courtyards stay open. A building with mapped `building:part`s
normally uses just those parts. For outlines in `PARTIAL_OUTLINES` the art shows a building where
parts leave a gap (for example the garage over the 30 on 3rd Street). The pipeline fills only the
unmapped area at the outline's height, preserving the parts' own heights. Check new entries against
the drawn roads first, since a tower's outline can include an open plaza or a setback.
Underground stations and free-standing roofs are left out. Buildings the
art draws that OSM lacks (pier sheds and kiosks on the waterfront, the two buildings by the fountain at
the foot of Market) are listed as `DRAWN` in `occlusion.py`: each outline traced around the drawn
building, kept as the lat/lon its points project from, with a height, and filled at that height. Where
the F's track is drawn over the foot of a wall it runs in front of, the lower wall is a separate outline
at height 1, so the tunnel band fades there but the streetcar stays in view. The outlines follow the
art: trace them again if it is redrawn there, and check them against it after a refit of the georef.

### Water and the map's shape

The map is the bounding box of the art, so with the waterfront arm most of its width is empty. That
area is painted the fog colour (`#eaeef3`) with a soft edge, and `extent.json` lists the rectangles the
art does fill (`rects`, full-map px `[x0, y0, x1, y1]`); the page keeps the camera over them.
`water.json` names the mask (`path`, relative to the page) and its `scale`; `water.png` is an 8-bit
grey image at 1/4 of the full map (`scale` 4): 255 is open water, 0 is land
(piers and moored boats are land), values between are a soft shore, and a point outside it is not
water. It is where the art has the flat water colour, RGB(118, 178, 204), in large connected areas, so it
matches the painted water exactly.

### Night lighting

The web page and iPhone app read optional `web/public/map/windows.json` alongside
the tiles. Its `width` and `height` must match the manifest. Each entry in `panes`
is six integers `[centreX, centreY, width, height, drop, tone]` in full-resolution
map pixels, measured from the top left with y increasing downwards. Width and
height are 1–40 px. The right edge is `drop` pixels below the left, up to the
pane width in either direction. Tones 0–3 are cream, gold, amber and peach.
Tone 4 backlights an elliptical clock while keeping the drawn numerals and hands.

New art can emit the lit subset of visible glass directly after occlusion.
Replace or remove this file when changing art, even if dimensions stay the same.
For this illustration, run `python3 art/pipeline/windows.py` from the repo root.
It reads z0 tiles and the building mask, selects repeated framed glass with
a stable per-tile seed, and includes hand-placed Ferry Building panes. Check
the landmark coordinates after any change to the waterfront. Only the index
is written. Both clients grade visible tiles in memory.

### How the seams are hidden

1. **Tone.** Adjacent tiles get a smooth multiplicative correction toward a feathered consensus, in log
   space, ignoring places where the tiles drew different things (`tone.py`).
2. **Cut.** Tiles are joined along min-disagreement paths through each overlap rather than a straight
   line or a crossfade (`stitch3.py`), so there is no visible band and no double image.
3. **Heal.** An 896 px window centred on every seam crossing is redrawn by the model with the stitched
   art as its input, colour matched broadly to that input, and pasted back along a graph cut that forces
   the old seam to come from the redraw and the window border from the old art (`heal.py`).
4. **Join.** Frames are joined the same way on one canvas (`compose.py`): warp, place, tone match, graph
   cut, then heal the joins where the cut still disagrees.

### Geometry

Google Earth captures are perspective, so scale changes about 8% from top to bottom of a frame. Each
frame is first mapped through a ground-plane homography to a parallel oblique projection
(`rectify.py`), after which neighbouring frames agree in scale to about 0.2%. In that projection a
point (E, N, h) lands at `X = a0 E + a1 N + b0`, `Y = a3 E + a4 N + b1 - k h`. `final.py` fits the
affine from the frame targets and then removes the relief term, so a single affine
`MapManifest.georef` holds over the hills. `k` is the fitted value (about 6.5 px per metre of height
on the canvas), not the 45 degree theory (7.2): OSM building roofs agree with the fit.

### Running the model safely

The model needs about 10 GB. `gen.sh` runs one generation under a watchdog that kills it if free memory
drops below 35% or cannot be read, and always passes `--mlx-cache-limit-gb 4`. The pipeline runs one model process at a time by default (`MAX_MODEL_RUNS`): on this Mac two at once reached the watchdog line.
`heal.py` starts a run only when fewer than `MAX_MODEL_RUNS` (default 1) are going and free memory is
at least 60% plus 20% for each run already going: one run takes about 20% of memory at its peak, and
two overlapping runs have reached the 35% line. A run the watchdog kills is retried after a pause.
Create `map/PAUSE` to hold new runs while doing heavy work alongside. `PER_RUN`, `START_FREE` and
`SETTLE` (seconds a new run holds the start lock) can be set in the environment; leave them unless the
person who owns the Mac has said more runs are fine, and never lower the watchdog line.

Python needs pillow, numpy, scipy, opencv-python-headless and PyMaxflow.
