#!/bin/sh
# R02: the seam fixes kept after heal.py, replayed in order (see README.md here).
# Run from the art work folder: sh PIPELINE/side/fixes/R02.sh   (env PY, default python3; PIPE, default this script's ../..)
# The first run keeps heal.py's art as *_prespots.png; every run starts again from that copy.
# Model steps (heal_spots.py, heal_mask.py) read their redraw from the frame's cache (hspots/ by spot, hmask/ by
# centre) when it is there. Without it they draw again, and the redraw matches the old one only with the same
# seed, the same input art and the same machine.
set -e
PY=${PY:-python3}
PIPE=${PIPE:-$(cd "$(dirname "$0")/../.." && pwd)}
unset FEATHER MARGIN SEED DRAW_PROMPT RECUT_R RECUT_MAX_STEP   # tool settings come only from this script
F=side/R02; A=$F/art_healed.png
[ -f $F/art_healed_prespots.png ] || cp $A $F/art_healed_prespots.png
cp $F/art_healed_prespots.png $A

# 1. re-cuts (recut_spots.py starts from the prespots copy every time)
"$PY" "$PIPE/recut_spots.py" $F 2848,1824

# 2. lane trims
# 500,2200: one erase per red band on the tower facade, then a model pass to clean the blots
"$PY" "$PIPE/lane_trim.py" $A $A erase 552,2124 erase 550,2151 erase 476,2197 erase 553,2246 erase 417,2263 erase 479,2316
MAX_MODEL_RUNS=1 SEED=42 DRAW_PROMPT=p_corridor_empty.txt "$PY" "$PIPE/heal_spots.py" $F 504,2216
# 2336,2912: the lane stub at the plaza edge, then a model pass over the smear
"$PY" "$PIPE/lane_trim.py" $A $A erase 2330,2903
MAX_MODEL_RUNS=1 SEED=42 DRAW_PROMPT=p_corridor_empty.txt "$PY" "$PIPE/heal_spots.py" $F 2334,2900
