#!/bin/sh
# R14: the seam fixes kept after heal.py, replayed in order (see README.md here).
# Run from the art work folder: sh PIPELINE/side/fixes/R14.sh   (env PY, default python3; PIPE, default this script's ../..)
# The first run keeps heal.py's art as *_prespots.png; every run starts again from that copy.
# Model steps (heal_spots.py, heal_mask.py) read their redraw from the frame's cache (hspots/ by spot, hmask/ by
# centre) when it is there. Without it they draw again, and the redraw matches the old one only with the same
# seed, the same input art and the same machine.
set -e
PY=${PY:-python3}
PIPE=${PIPE:-$(cd "$(dirname "$0")/../.." && pwd)}
unset FEATHER MARGIN SEED DRAW_PROMPT RECUT_R RECUT_MAX_STEP   # tool settings come only from this script
F=side/R14; A=$F/art_healed.png
[ -f $F/art_healed_prespots.png ] || cp $A $F/art_healed_prespots.png
cp $F/art_healed_prespots.png $A

# 1. re-cuts (recut_spots.py starts from the prespots copy every time)
"$PY" "$PIPE/recut_spots.py" $F 608,320 2784,1120

# 2. redraws
# 1888,160: inside a street tree's shadow one tile drew the red line pale blue-white. A clean red stretch from
# 40 px down the line is copied over it and darkened to the shade, then a model pass cut in only around the edit.
FEATHER=0.6 "$PY" "$PIPE/hand_fix.py" $A $A copy 1886,148:1896,148:1866,179:1856,179 -41,40 tint 1886,148:1896,148:1866,179:1856,179 1899,179 1873,153 9000,179
MARGIN=8 MAX_MODEL_RUNS=1 SEED=42 DRAW_PROMPT=p_corridor_empty.txt "$PY" "$PIPE/heal_mask.py" $F 1875,164 1884,144:1900,144:1868,183:1852,183
# 2848,2208: keep the lower tile's path (grey road, red lane on its right). The upper tile's red road, the same
# road, is repainted in the lower road's grey, keeping its white lines, outline and shading.
FEATHER=1 "$PY" "$PIPE/hand_fix.py" $A $A paint 2940,2026:2992,2046:2905,2117:2885,2128:2884,2156:2858,2160:2855,2205:2851,2232:2845,2262:2796,2262:2798,2140:2825,2103:2890,2056 2850,2120 2850,2300
