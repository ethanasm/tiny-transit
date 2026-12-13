#!/bin/sh
# X2: the seam fixes kept after heal.py, replayed in order (see README.md here).
# Run from the art work folder: sh PIPELINE/side/fixes/X2.sh   (env PY, default python3; PIPE, default this script's ../..)
# The first run keeps heal.py's art as *_prespots.png; every run starts again from that copy.
# Waterfront frame: the steps work on art_healed_model.png and paint the water again into art_healed.png.
# Model steps (heal_spots.py, heal_mask.py) read their redraw from the frame's cache (hspots/ by spot, hmask/ by
# centre) when it is there. Without it they draw again, and the redraw matches the old one only with the same
# seed, the same input art and the same machine.
set -e
PY=${PY:-python3}
PIPE=${PIPE:-$(cd "$(dirname "$0")/../.." && pwd)}
unset FEATHER MARGIN SEED DRAW_PROMPT RECUT_R RECUT_MAX_STEP   # tool settings come only from this script
F=side/X2; A=$F/art_healed.png; M=$F/art_healed_model.png
[ -f $F/art_healed_model_prespots.png ] || cp $M $F/art_healed_model_prespots.png
[ -f $F/art_healed_prespots.png ] || cp $A $F/art_healed_prespots.png
cp $F/art_healed_model_prespots.png $M; cp $F/art_healed_prespots.png $A

# 1. model spot-heals (one window per spot, from the current art)
MAX_MODEL_RUNS=1 SEED=42 DRAW_PROMPT=p_corridor_empty.txt "$PY" "$PIPE/heal_spots.py" $F 1824,288

# 2. lane trims (on the model art, then the water painted again)
"$PY" "$PIPE/lane_trim.py" $M $M square 2705,2295 square 2750,2320 square 700,115
"$PY" "$PIPE/water_frame.py" paint $M $F/water.png $A $F/raw.png
