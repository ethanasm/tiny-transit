# Side frame seam fixes

heal.py's model pass leaves about 27% of a side frame's seam px unhealed. The seams that still showed were scored
(`seam_score.py`), judged by eye at 1:1 and at 50%, and fixed in up to five stages, in this order:

1. Re-cuts (`recut_spots.py`). Where the source tiles agree, the art round the spot is cut again from one source
   tile, so a building or lane the seam broke comes out whole.
2. Model spot-heals (`heal_spots.py`). Where the seam is a tone wash, band or haze, the model redraws an 896 px
   window round the spot and the redraw is cut in over the old seams.
3. Lane trims (`lane_trim.py`). A red lane the seam cut on a diagonal is ended square, carried on, or erased. Two
   frames get a spot-heal over the smear an erase left.
4. Hand fixes (`hand_fix.py`). X0 only: a lane's chevron end and a tone wedge beside it are evened by hand.
5. Redraws (`hand_fix.py`, `lane_trim.py`, `keep_trees.py`, `heal_mask.py`). A few streets that the two tiles draw
   differently: one tile's street is kept and the other half is edited to agree, with a masked model pass where
   that helped.

Only the steps that were kept are here. Each `NAME.sh` replays them for one frame, in order, with their exact
arguments and settings. A frame with nothing kept has a one-line script that says so. The waterfront frames
(X0 to X2) are fixed on `art_healed_model.png`, and each step paints the water again into `art_healed.png` with
`water_frame.py paint`.

## Running a script

Run it from the art work folder, the one that holds `side/` and `map/`:

```bash
PY=/path/to/venv/bin/python sh /path/to/repo/art/pipeline/side/fixes/L00.sh
```

`PY` defaults to `python3`. `PIPE`, the pipeline folder, defaults to the script's `../..`. The frame folder needs its
`tile_RC.png` files and `art_healed.png` as heal.py wrote it (X frames also `art_healed_model.png`, `water.png` and
`raw.png`). The first run copies heal.py's art to `art_healed_prespots.png` (and `art_healed_model_prespots.png`),
and every run starts again from those copies, so a script can be run again. The tools also leave their own files
in the frame folder (`recut_pairs.png`, `heal_pairs.png`, `art_healed_preheal.png` and so on).

## Model steps

The `heal_spots.py` and `heal_mask.py` steps draw with the model. Each keeps its redraw in the frame folder
(`hspots/` by spot, `hmask/` by centre) and reads it from there on a later run. Without that cache the step draws
again, and the new redraw matches the old one only with the same seed (42), the same input art and the same
machine. Anywhere else the result differs inside those windows. Keep the caches with a frame to replay it exactly.
The cache is keyed by spot, not by input, so delete an entry if the art before that step changed.

All 33 scripts were checked on copies of the frames: run from heal.py's art with the model steps served from
the caches, each rebuilt its frame's final `art_healed.png` (and `art_healed_model.png`) byte for byte.
