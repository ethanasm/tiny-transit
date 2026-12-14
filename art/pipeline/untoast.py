"""Paint over Google Earth's "Find and manage all your projects" toast, which a fresh browser profile
shows at the top left of every capture (rows 80-176, columns 0-360) and capture.cjs fails to dismiss.
The rows just below it are mirrored up over it: a plausible strip of ground the model redraws anyway.
usage: untoast.py CAP_DIR   (the folder capture.cjs wrote, side/cap for the side frames)
Idempotent: each capture done is listed in CAP_DIR/untoasted.txt with the time it was written after the fix, so
a capture taken again under the same name is fixed again."""
import os, sys
from PIL import Image
d = sys.argv[1]; done_path = os.path.join(d, "untoasted.txt")
done = dict(l.split() for l in open(done_path).read().splitlines() if len(l.split()) == 2) if os.path.exists(done_path) else {}
Y0, Y1, X1 = 78, 178, 362
for f in sorted(os.listdir(d)):
    p = os.path.join(d, f)
    if not f.startswith("cap_") or done.get(f) == str(os.stat(p).st_mtime_ns): continue
    im = Image.open(p).convert("RGB")
    below = im.crop((0, Y1, X1, Y1 + (Y1 - Y0))).transpose(Image.FLIP_TOP_BOTTOM)
    im.paste(below, (0, Y0)); im.save(p)
    done[f] = str(os.stat(p).st_mtime_ns); print("untoasted", f)
open(done_path, "w").write("".join(f"{f} {t}\n" for f, t in sorted(done.items())))
