#!/bin/sh
# L12: the seam fixes kept after heal.py, replayed in order (see README.md here).
# Run from the art work folder: sh PIPELINE/side/fixes/L12.sh   (env PY, default python3; PIPE, default this script's ../..)
# The first run keeps heal.py's art as *_prespots.png; every run starts again from that copy.
# Model steps (heal_spots.py, heal_mask.py) read their redraw from the frame's cache (hspots/ by spot, hmask/ by
# centre) when it is there. Without it they draw again, and the redraw matches the old one only with the same
# seed, the same input art and the same machine.
set -e
PY=${PY:-python3}
PIPE=${PIPE:-$(cd "$(dirname "$0")/../.." && pwd)}
unset FEATHER MARGIN SEED DRAW_PROMPT RECUT_R RECUT_MAX_STEP   # tool settings come only from this script
F=side/L12; A=$F/art_healed.png
[ -f $F/art_healed_prespots.png ] || cp $A $F/art_healed_prespots.png
cp $F/art_healed_prespots.png $A

# 1. re-cuts (recut_spots.py starts from the prespots copy every time)
"$PY" "$PIPE/recut_spots.py" $F 1120,1888 2080,2656

# 2. model spot-heals (one window per spot, from the current art)
MAX_MODEL_RUNS=1 SEED=42 DRAW_PROMPT=p_corridor_empty.txt "$PY" "$PIPE/heal_spots.py" $F 1248,288 2848,1248

# 3. lane trims
"$PY" "$PIPE/lane_trim.py" $A $A square 85,1790
