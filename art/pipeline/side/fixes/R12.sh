#!/bin/sh
# R12: the seam fixes kept after heal.py, replayed in order (see README.md here).
# Run from the art work folder: sh PIPELINE/side/fixes/R12.sh   (env PY, default python3; PIPE, default this script's ../..)
# The first run keeps heal.py's art as *_prespots.png; every run starts again from that copy.
# Model steps (heal_spots.py, heal_mask.py) read their redraw from the frame's cache (hspots/ by spot, hmask/ by
# centre) when it is there. Without it they draw again, and the redraw matches the old one only with the same
# seed, the same input art and the same machine.
set -e
PY=${PY:-python3}
PIPE=${PIPE:-$(cd "$(dirname "$0")/../.." && pwd)}
unset FEATHER MARGIN SEED DRAW_PROMPT RECUT_R RECUT_MAX_STEP   # tool settings come only from this script
F=side/R12; A=$F/art_healed.png
[ -f $F/art_healed_prespots.png ] || cp $A $F/art_healed_prespots.png
cp $F/art_healed_prespots.png $A

# 1. model spot-heals (one window per spot, from the current art)
MAX_MODEL_RUNS=1 SEED=42 DRAW_PROMPT=p_corridor_empty.txt "$PY" "$PIPE/heal_spots.py" $F 1312,96

# 2. redraws
# 2848,2464: keep the lower tile's street. Its clean 212 px stretch below the seam is copied twice up the road,
# over the upper tile's house-side lane, U-turn loop and crossed white lines, to the crossing at about 3020,2170.
FEATHER=1.5 "$PY" "$PIPE/hand_fix.py" $A $A copy 2689,2418:2843,2270:2949,2381:2795,2528 -153,147 copy 2843,2270:2996,2124:3102,2234:2949,2381 -306,294
# the upper tile's red pieces left outside the copy
"$PY" "$PIPE/lane_trim.py" $A $A erase 2860,2252 erase 2982,2149 erase 2649,2449 erase 2668,2386 erase 2676,2442 erase 2608,2446 erase 2830,2295 erase 3086,2183
# a dark red remnant of the upper lane in the house-side shade, made grey
FEATHER=1 "$PY" "$PIPE/hand_fix.py" $A $A paint 2858,2232:2989,2106:3008,2126:2877,2252 2918,2193 2890,2250
# model pass over the whole copied band (cut in only there)
MARGIN=10 MAX_MODEL_RUNS=1 SEED=42 DRAW_PROMPT=p_corridor_empty.txt "$PY" "$PIPE/heal_mask.py" $F 2874,2336 2617,2429:2978,2083:3116,2227:2756,2573
# the thin red kerb line the model drew along the band's house-side edge, taken out
FEATHER=0.7 "$PY" "$PIPE/hand_fix.py" $A $A paint 2687,2401:2997,2103:3014,2120:2704,2418 2776,2335 2890,2250
"$PY" "$PIPE/lane_trim.py" $A $A erase 2784,2330 erase 2880,2247 erase 2960,2170 erase 2822,2288 erase 2915,2200
