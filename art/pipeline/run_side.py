"""Draw the side frames (either side of the Market spine), one model process at a time. Restartable.
Same capture crop and tiling as the spine run (run_spine.py in the repo); no Market deshadowing (Market is not in these frames)."""
import json, os, subprocess, sys, time
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE); from heal import draw
CROP = (0, 98, 3136, 3130); SX, SY, N = 560, 534, 5
caps = json.load(open("side/captures.json"))["caps"]
only = sys.argv[1:]
log = open("side/progress.log", "a")
def say(m): line = f"{time.strftime('%H:%M:%S')} {m}"; print(line, flush=True); log.write(line + "\n"); log.flush()
HOLD = os.path.abspath("side/HOLD")   # while this file exists, side frames wait (the spine join heals go first)
for c in caps:
    while os.path.exists(HOLD): time.sleep(10)
    n = c["name"]
    if only and n not in only: continue
    d = f"side/{n}"; os.makedirs(d, exist_ok=True)
    if os.path.exists(f"{d}/art_healed.png"): continue
    if not os.path.exists(f"{d}/prep.png"):
        Image.open(f"side/cap/cap_{n}.png").convert("RGB").crop(CROP).save(f"{d}/raw.png")
        subprocess.run([sys.executable, f"{HERE}/prep_capture.py", f"{d}/raw.png", f"{d}/prep.png", "-100", "1568"], check=True, capture_output=True)
        im = Image.open(f"{d}/prep.png")
        for r in range(N):
            for col in range(N): im.crop((col * SX, r * SY, col * SX + 896, r * SY + 896)).save(f"{d}/base_{r}{col}.png")
    for r in range(N):
        for col in range(N):
            draw(os.path.abspath(f"{d}/base_{r}{col}.png"), os.path.abspath(f"{d}/tile_{r}{col}.png"))
    say(f"{n} drawn")
    p = subprocess.run([sys.executable, f"{HERE}/heal.py", d], capture_output=True, text=True)
    say(p.stdout.strip().splitlines()[-1] if p.stdout.strip() else p.stderr[-300:])
say("side frames done")
