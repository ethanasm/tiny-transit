"""The Ferry Building as the shore's edge: clear the floats, gangway piers, pier stubs and the south ferry piers
off the waterfront canvas (clear_floats.py), keep the Ferry Building's promenade whole, and clear the landing ramp
and gangway head left on its edge.  ferry_fix.py JOINED.png   (in place; keeps JOINED_before_floats.png)"""
import os, shutil, subprocess, sys
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
HERE = os.path.dirname(os.path.abspath(__file__))
WATER = np.array([118, 178, 204], np.uint8)
p = sys.argv[1]; bak = p.replace(".png", "_before_floats.png")
if not os.path.exists(bak): shutil.copy(p, bak)
for box in (("9800", "7030", "11560", "8831"), ("11560", "7300", "15000", "8831")):
    subprocess.run([sys.executable, f"{HERE}/clear_floats.py", p, p, *box], check=True)
a = np.array(Image.open(p).convert("RGB")); o = np.asarray(Image.open(bak).convert("RGB"))
# the promenade's seaward edge runs from (12480, 7245) to (13650, 7362): everything above it is as it was
for x in range(12440, 13800):
    ye = int(7245 + (x - 12480) * 0.1) + 6
    a[7240:ye, x] = o[7240:ye, x]
# the landing ramp at the foot of the Ferry Building and the gangway head at its north corner
for x in range(13128, 13256):
    a[int(7245 + (x - 12480) * 0.1) + 4:7432, x] = WATER
a[7383:7424, 13676:13756] = WATER
# the walkway and shed end of a south ferry pier, which hangs on the promenade north of the plaza, and the
# corner of the slip wall beside it
a[7114:7346, 11258:11354] = WATER
a[7238:7346, 11330:11376] = WATER
a[7238:7300, 11348:11368] = WATER
Image.fromarray(a).save(p)
print("ferry building front cleared")
