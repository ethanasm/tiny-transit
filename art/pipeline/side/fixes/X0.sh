#!/bin/sh
# X0: the seam fixes kept after heal.py, replayed in order (see README.md here).
# Run from the art work folder: sh PIPELINE/side/fixes/X0.sh   (env PY, default python3; PIPE, default this script's ../..)
# The first run keeps heal.py's art as *_prespots.png; every run starts again from that copy.
# Waterfront frame: the steps work on art_healed_model.png and paint the water again into art_healed.png.
# Model steps (heal_spots.py, heal_mask.py) read their redraw from the frame's cache (hspots/ by spot, hmask/ by
# centre) when it is there. Without it they draw again, and the redraw matches the old one only with the same
# seed, the same input art and the same machine.
set -e
PY=${PY:-python3}
PIPE=${PIPE:-$(cd "$(dirname "$0")/../.." && pwd)}
unset FEATHER MARGIN SEED DRAW_PROMPT RECUT_R RECUT_MAX_STEP   # tool settings come only from this script
F=side/X0; A=$F/art_healed.png; M=$F/art_healed_model.png
[ -f $F/art_healed_model_prespots.png ] || cp $M $F/art_healed_model_prespots.png
[ -f $F/art_healed_prespots.png ] || cp $A $F/art_healed_prespots.png
cp $F/art_healed_model_prespots.png $M; cp $F/art_healed_prespots.png $A

# 1. re-cuts (recut_spots.py starts from the prespots copy every time)
"$PY" "$PIPE/recut_spots.py" $F 320,768

# 2. model spot-heals (one window per spot, from the current art)
MAX_MODEL_RUNS=1 SEED=42 DRAW_PROMPT=p_corridor_empty.txt "$PY" "$PIPE/heal_spots.py" $F 1952,2656

# 3. hand fixes (on the model art, then the water painted again)
# 2976,1248: the red band's chevron end becomes a square end over the tan path; the tone wedge on the road
# beside it is evened (grad ramps, crosswalk left out)
FEATHER=2 "$PY" "$PIPE/hand_fix.py" $M $M grad 2879,1190:2979,1190:2979,1300:2879,1300 2930,1310 2930,1312
FEATHER=8 "$PY" "$PIPE/hand_fix.py" $M $M grad 2730,1134:2842,1134:2842,1320:2730,1320 2790,1128 2790,1340
"$PY" "$PIPE/water_frame.py" paint $M $F/water.png $A $F/raw.png
