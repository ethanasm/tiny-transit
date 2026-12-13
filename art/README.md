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

Run everything from a work folder outside the repo (the images are several GB). Scripts read and write
`spine/`, `side/` and `map/` under the current folder.

| Step | Script | Writes |
|:-----|:-------|:-------|
| Capture | `node capture.cjs spine/captures.json` (and `side/captures.json`) | `*/cap/cap_*.png` |
| Draw the spine | `run_spine.py` | `spine/cNN/tile_RC.png`, `art.png` |
| Draw the sides | `run_side.py` | `side/XNN/...` |
| Heal seams inside a frame | `heal.py FRAME_DIR [--edges]` | `FRAME_DIR/art_healed.png` |
| Heights | `dem.py` | `map/dem.json` (USGS 3DEP point service, 80 m grid) |
| Place frames | `positions.py` | `map/layout.json` |
| Join frames | `compose.py map/layout.json map/join` | `map/join/joined.png` |
| Georeference and tile | `final.py map/join map/out [--F 0.6] [--q 72]` | `map/out/manifest.json`, `z0..z2/` |
| Check | `lanefit.py`, `overlay_st.py` | lane offsets, station overlay sheet |

Then copy `map/out/*` over `web/public/map/`.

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
affine from the frame targets and then removes the relief term (`k` fixed to the camera's own value),
so a single affine `MapManifest.georef` holds over the hills. Residuals against OSM lanes are about
2 to 4 m.

### Running the model safely

The model needs about 10 GB. `gen.sh` runs one generation under a watchdog that kills it if free memory
drops below 35%, and always passes `--mlx-cache-limit-gb 4`. Run one model process at a time
(`heal.py` checks `pgrep -f mflux-generate` and waits for 60% free before starting one). Create
`map/PAUSE` to hold new runs while doing heavy work alongside.

Python needs pillow, numpy, scipy, opencv-python-headless and PyMaxflow.
