#!/bin/sh
# L06: the seam fixes kept after heal.py, replayed in order (see README.md here).
# Run from the art work folder: sh PIPELINE/side/fixes/L06.sh   (env PY, default python3; PIPE, default this script's ../..)
# The first run keeps heal.py's art as *_prespots.png; every run starts again from that copy.
set -e
PY=${PY:-python3}
PIPE=${PIPE:-$(cd "$(dirname "$0")/../.." && pwd)}
unset FEATHER MARGIN SEED DRAW_PROMPT RECUT_R RECUT_MAX_STEP   # tool settings come only from this script
F=side/L06; A=$F/art_healed.png
[ -f $F/art_healed_prespots.png ] || cp $A $F/art_healed_prespots.png
cp $F/art_healed_prespots.png $A

# 1. re-cuts (recut_spots.py starts from the prespots copy every time)
"$PY" "$PIPE/recut_spots.py" $F 608,2912 2464,288 2976,864

# 2. redraws
# 1952,352: keep the left tile's street (brick sidewalk, green strip, dark red lane) and make the right tile's agree.
# The right tile's strip and lane top sit 10 px higher: shift that band down.
FEATHER=1 "$PY" "$PIPE/hand_fix.py" $A $A copy 1966,310:2180,310:2180,352:1946,352 0,-10
# Brick sidewalk ends square at x 1956; lane and strip joined on a vertical.
FEATHER=1 "$PY" "$PIPE/hand_fix.py" $A $A copy 1930,296:1956,296:1956,333:1930,333 -48,0 copy 1956,294:1984,294:1984,332:1956,332 40,0 copy 1930,333:1962,333:1962,361:1930,361 -48,0
# The right lane's lower edge 3 px down; the right lane and green strip tinted to the left tile's colours.
FEATHER=0.7 "$PY" "$PIPE/hand_fix.py" $A $A copy 1962,355:2182,355:2182,362:1962,362 0,-3 tint 1962,346:2200,346:2200,357:1962,357 1990,351 1920,351 2400,351 tint 1962,330:2070,330:2070,342:1962,342 1990,336 1920,336 2300,336
