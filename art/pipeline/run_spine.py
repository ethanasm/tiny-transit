"""Draw the whole Market spine, one model process at a time. Safe to stop and restart: finished tiles are kept.
For each capture: crop off the Google Earth UI, clean shadows and tint on Market, cut 5x5 tiles of 896 px,
draw each with the empty-streets prompt under the watchdog, then stitch the capture's tiles."""
import json, os, subprocess, sys, time
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__))
CROP = (0, 98, 3136, 3130); SX, SY, N = 560, 534, 5
caps = json.load(open("spine/captures.json"))["caps"]
log = open("spine/progress.log", "a")
def say(msg): line = f"{time.strftime('%H:%M:%S')} {msg}"; print(line, flush=True); log.write(line + "\n"); log.flush()
def model_running(): return subprocess.run(["pgrep", "-f", "mflux-generate"], capture_output=True).returncode == 0
say(f"start, {len(caps)} captures, {N * N} tiles each")
for c in caps:
    i = c["i"]; d = f"spine/c{i:02d}"; os.makedirs(d, exist_ok=True); src = f"spine/cap/cap_{i:02d}.png"
    if os.path.exists(f"{d}/art.png"): say(f"c{i:02d} already done"); continue
    waited = 0
    while not os.path.exists(src) or time.time() - os.path.getmtime(src) < 5:
        if waited == 0: say(f"c{i:02d} waiting for capture")
        time.sleep(15); waited += 15
        if waited > 3600: say(f"c{i:02d} capture never arrived, stopping"); sys.exit(1)
    if not os.path.exists(f"{d}/prep.png"):
        Image.open(src).convert("RGB").crop(CROP).save(f"{d}/raw.png")
        subprocess.run([sys.executable, f"{HERE}/prep_capture.py", f"{d}/raw.png", f"{d}/prep.png", "230", "1568"], check=True, capture_output=True)
        im = Image.open(f"{d}/prep.png")
        for r in range(N):
            for col in range(N): im.crop((col * SX, r * SY, col * SX + 896, r * SY + 896)).save(f"{d}/base_{r}{col}.png")
    for r in range(N):
        for col in range(N):
            out = f"{d}/tile_{r}{col}.png"
            if os.path.exists(out): continue
            for attempt in (1, 2):
                while model_running(): time.sleep(5)
                p = subprocess.run([f"{HERE}/gen.sh", out, f"{HERE}/p_corridor_empty.txt", "896", "896", f"{d}/base_{r}{col}.png"], capture_output=True, text=True)
                say(p.stdout.strip() or p.stderr.strip()[-200:])
                if p.returncode == 0 and os.path.exists(out): break
                if attempt == 2: say("two failures in a row, stopping so nothing runs unattended"); sys.exit(2)
                time.sleep(60)
    p = subprocess.run([sys.executable, f"{HERE}/stitch3.py", d, f"{d}/art.png"], capture_output=True, text=True)
    say(f"c{i:02d} stitched: {p.stdout.strip()}{p.stderr.strip()[-300:]}")
    Image.open(f"{d}/art.png").convert("RGB").resize((784, 758), Image.LANCZOS).save(f"{d}/art_small.jpg", quality=82)
say("all captures drawn")
