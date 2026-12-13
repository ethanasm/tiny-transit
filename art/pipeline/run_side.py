"""Draw the side frames (either side of the Market spine), one model process at a time. Restartable.
Same capture crop and tiling as the spine run (run_spine.py in the repo); no Market deshadowing (Market is not in these frames)."""
import json, os, subprocess, sys, time
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE); from heal import draw
CROP = (0, 98, 3136, 3130); SX, SY, N = 560, 534, 5
caps = json.load(open(os.environ.get("SIDE_CAPS", "side/captures.json")))["caps"]
only = sys.argv[1:]
log = open("side/progress.log", "a")
def say(m): line = f"{time.strftime('%H:%M:%S')} {m}"; print(line, flush=True); log.write(line + "\n"); log.flush()
WATER = os.environ.get("SIDE_WATER") == "1"   # waterfront frames: flat water in, all-water tiles skipped, water painted flat after healing (side/water_frame.py)
import numpy as np, shutil
WATER_TOOL = os.path.join(os.path.dirname(os.path.abspath(__file__)), "water_frame.py")   # next to this script
HOLD = os.path.abspath(os.environ.get("SIDE_HOLD", "side/HOLD"))   # while this file exists, side frames wait (the spine join heals go first)
for c in caps:
    while os.path.exists(HOLD): time.sleep(10)
    n = c["name"]
    if only and n not in only: continue
    d = f"side/{n}"; os.makedirs(d, exist_ok=True)
    if os.path.exists(f"{d}/art_healed.png"):
        if WATER and not os.path.exists(f"{d}/art_healed_model.png"):
            shutil.copy(f"{d}/art_healed.png", f"{d}/art_healed_model.png")
            subprocess.run([sys.executable, WATER_TOOL, "paint", f"{d}/art_healed_model.png", f"{d}/water.png", f"{d}/art_healed.png", f"{d}/raw.png"], check=True)
        continue
    if not os.path.exists(f"{d}/prep.png"):
        Image.open(f"side/cap/cap_{n}.png").convert("RGB").crop(CROP).save(f"{d}/raw.png")
        subprocess.run([sys.executable, f"{HERE}/prep_capture.py", f"{d}/raw.png", f"{d}/prep.png", "-100", "1568"], check=True, capture_output=True)
        if WATER:
            subprocess.run([sys.executable, WATER_TOOL, "mask", f"{d}/raw.png", f"{d}/water.png"], check=True)
            subprocess.run([sys.executable, WATER_TOOL, "paint", f"{d}/prep.png", f"{d}/water.png", f"{d}/prep.png"], check=True)
        im = Image.open(f"{d}/prep.png")
        for r in range(N):
            for col in range(N): im.crop((col * SX, r * SY, col * SX + 896, r * SY + 896)).save(f"{d}/base_{r}{col}.png")
    wm = np.asarray(Image.open(f"{d}/water.png")) > 127 if WATER else None
    for r in range(N):
        for col in range(N):
            b, t = f"{d}/base_{r}{col}.png", f"{d}/tile_{r}{col}.png"
            if WATER and not os.path.exists(t) and wm[r * SY:r * SY + 896, col * SX:col * SX + 896].mean() > 0.97:
                shutil.copy(b, t); continue        # open water only: nothing for the model to draw
            # only tiles that show water get the water prompt; on land it turns blue courts and pale plazas into ponds
            dry = WATER and wm[r * SY:r * SY + 896, col * SX:col * SX + 896].mean() < 0.02
            draw(os.path.abspath(b), os.path.abspath(t), "p_corridor_empty.txt" if dry else None)
    say(f"{n} drawn")
    p = subprocess.run([sys.executable, f"{HERE}/heal.py", d], capture_output=True, text=True)
    say(p.stdout.strip().splitlines()[-1] if p.stdout.strip() else p.stderr[-300:])
    if WATER and os.path.exists(f"{d}/art_healed.png"):
        shutil.copy(f"{d}/art_healed.png", f"{d}/art_healed_model.png")
        subprocess.run([sys.executable, WATER_TOOL, "paint", f"{d}/art_healed_model.png", f"{d}/water.png", f"{d}/art_healed.png", f"{d}/raw.png"], check=True)
        say(f"{n}: water painted")
say("side frames done")
