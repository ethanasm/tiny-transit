#!/bin/sh
# X1: the seam fixes kept after heal.py, replayed in order (see README.md here).
# Run from the art work folder: sh PIPELINE/side/fixes/X1.sh   (env PY, default python3; PIPE, default this script's ../..)
# The first run keeps heal.py's art as *_prespots.png; every run starts again from that copy.
# Waterfront frame: the steps work on art_healed_model.png and paint the water again into art_healed.png.
set -e
PY=${PY:-python3}
PIPE=${PIPE:-$(cd "$(dirname "$0")/../.." && pwd)}
unset FEATHER MARGIN SEED DRAW_PROMPT RECUT_R RECUT_MAX_STEP   # tool settings come only from this script
F=side/X1; A=$F/art_healed.png; M=$F/art_healed_model.png
[ -f $F/art_healed_model_prespots.png ] || cp $M $F/art_healed_model_prespots.png
[ -f $F/art_healed_prespots.png ] || cp $A $F/art_healed_prespots.png
cp $F/art_healed_model_prespots.png $M; cp $F/art_healed_prespots.png $A

# 1. re-cuts (recut_spots.py starts from the prespots copy every time)
"$PY" "$PIPE/recut_spots.py" $F 672,96 704,320 1984,992

# 2. redraws (on the model art, then the water painted again)
# 288,1888: the upper tile's wide red lane is carried on beside the lower tile's green strip to the corner,
# with the street tree's canopy put back from the art before.
cp $M $F/art_healed_model_preredraw.png
"$PY" "$PIPE/lane_trim.py" $M $M carry 285,1870 250
"$PY" "$PIPE/keep_trees.py" $F/art_healed_model_preredraw.png $M $M 330,1970:405,1970:405,2050:330,2050
# 1184,2720: a solid stretch of the left tile's lane (y 2600-2700) is copied three times down the strip the right
# tile drew brown, to the frame's bottom edge; street trees put back over it; two lamp-head dots filled.
cp $M $F/art_healed_model_precopy.png
FEATHER=0.8 "$PY" "$PIPE/hand_fix.py" $M $M copy 1034,2736:1138,2736:1261,2840:1157,2840 -167,-140 copy 1157,2840:1261,2840:1380,2940:1276,2940 -286,-240 copy 1276,2940:1380,2940:1490,3040:1386,3040 -405,-340
"$PY" "$PIPE/keep_trees.py" $F/art_healed_model_precopy.png $M $M 1020,2700:1400,2700:1520,3032:1100,3032
FEATHER=0.7 "$PY" "$PIPE/hand_fix.py" $M $M inpaint 1120,2804:1130,2804:1130,2814:1120,2814 inpaint 1358,3004:1368,3004:1368,3014:1358,3014
rm $F/art_healed_model_precopy.png
"$PY" "$PIPE/water_frame.py" paint $M $F/water.png $A $F/raw.png
