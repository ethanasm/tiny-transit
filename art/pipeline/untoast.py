"""Paint over Google Earth's "Find and manage all your projects" toast, which a fresh browser profile
shows at the top left of every capture (rows 80-176, columns 0-360) and capture.cjs fails to dismiss.
The rows just below it are mirrored up over it: a plausible strip of ground the model redraws anyway.
Idempotent: a capture already done is listed in cap/untoasted.txt.  usage: untoast.py CAP_DIR"""
import os, sys
from PIL import Image
d = sys.argv[1]; done_path = os.path.join(d, "untoasted.txt")
done = set(open(done_path).read().split()) if os.path.exists(done_path) else set()
Y0, Y1, X1 = 78, 178, 362
for f in sorted(os.listdir(d)):
    if not f.startswith("cap_") or f in done: continue
    im = Image.open(os.path.join(d, f)).convert("RGB")
    below = im.crop((0, Y1, X1, Y1 + (Y1 - Y0))).transpose(Image.FLIP_TOP_BOTTOM)
    im.paste(below, (0, Y0)); im.save(os.path.join(d, f))
    done.add(f); print("untoasted", f)
open(done_path, "w").write("\n".join(sorted(done)) + "\n")
