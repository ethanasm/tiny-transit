"""Join the side columns (L00-L14, R00-R14) onto the finished join, a band of rows at a time, so the canvas the model
heals beside stays small and the joins already made (and the fixes on them) stay as they are.
  side_join.py BASE_JOIN OUT_JOIN [BAND ...]      BAND is 0-4: frames 00-02, 03-05, ... of both columns (default all)
Per band: crop BASE (or OUT, once it exists) around the band's frames with a margin, compose.py --base on the crop
with BASE_KEEP (env, default 300 canvas px) so a new frame only replaces base art near its edge, then lay the result
back over the full join (wf_join.py merge). Frame positions are map/layout.json's (the same fit as the spine's).
Logs to OUT_JOIN/../side_join.log; each band's work folder is OUT_JOIN_bandN."""
import json, os, shutil, subprocess, sys
import numpy as np
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import rectify
Image.MAX_IMAGE_PIXELS = None
PY = sys.executable
MARGIN = 700


def crop(src, od, x0, y0, x1, y1):
    c = json.load(open(f"{src}/canvas.json"))
    X0, Y0 = max(x0, c["x0"]), max(y0, c["y0"]); X1, Y1 = min(x1, c["x0"] + c["w"]), min(y1, c["y0"] + c["h"])
    os.makedirs(od, exist_ok=True)
    im = Image.open(f"{src}/joined.png").convert("RGB")
    im.crop((X0 - c["x0"], Y0 - c["y0"], X1 - c["x0"], Y1 - c["y0"])).save(f"{od}/joined.png"); del im
    v = np.load(f"{src}/valid.npy", mmap_mode="r")
    np.save(f"{od}/valid.npy", np.ascontiguousarray(v[Y0 - c["y0"]:Y1 - c["y0"], X0 - c["x0"]:X1 - c["x0"]]))
    json.dump({"x0": int(X0), "y0": int(Y0), "w": int(X1 - X0), "h": int(Y1 - Y0), "frames": []}, open(f"{od}/canvas.json", "w"))


def main():
    base, out = sys.argv[1], sys.argv[2]
    bands = [int(b) for b in sys.argv[3:]] or list(range(5))
    lay = {f["name"]: f for f in json.load(open("map/layout.json"))["frames"]}
    H = rectify.H_frame_to_par()
    cn = rectify.apply(H, np.array([[0, 0], [4480, 0], [0, 4480], [4480, 4480]], float)); lo, hi = cn.min(0), cn.max(0)
    log = open(f"{os.path.dirname(os.path.abspath(out))}/side_join.log", "a")
    say = lambda s: (print(s, flush=True), log.write(s + "\n"), log.flush())
    env = dict(os.environ, BASE_KEEP=os.environ.get("BASE_KEEP", "300"), MAX_MODEL_RUNS="1")
    for b in bands:
        names = [f"{s}{i:02d}" for i in range(3 * b, 3 * b + 3) for s in "LR"]
        fr = [{"name": n, "x": lay[n]["x"], "y": lay[n]["y"], "art": f"side/{n}/art_healed.png"} for n in names]
        xs = [f["x"] for f in fr]; ys = [f["y"] for f in fr]
        box = (int(min(xs) + lo[0]) - MARGIN, int(min(ys) + lo[1]) - MARGIN, int(max(xs) + hi[0]) + MARGIN, int(max(ys) + hi[1]) + MARGIN)
        src = out if os.path.exists(f"{out}/canvas.json") else base
        wd = f"{out}_band{b}"; cd = f"{wd}/base"
        say(f"band {b}: {' '.join(names)} from {src}, crop {box}")
        crop(src, cd, *box)
        json.dump({"frames": fr}, open(f"{wd}/layout.json", "w"), indent=1)
        args = [PY, f"{HERE}/compose.py", f"{wd}/layout.json", f"{wd}/join", "--base", cd] + (["--no-model"] if os.environ.get("NO_MODEL") else [])
        with open(f"{wd}/compose.log", "a") as lf:
            r = subprocess.run(args, env=env, stdout=lf, stderr=subprocess.STDOUT)
        if r.returncode: say(f"band {b}: compose failed ({r.returncode}), see {wd}/compose.log"); sys.exit(1)
        tmp = f"{out}_tmp"
        r = subprocess.run([PY, f"{HERE}/wf_join.py", "merge", src, f"{wd}/join", tmp], stdout=log, stderr=subprocess.STDOUT)
        if r.returncode: say(f"band {b}: merge failed"); sys.exit(1)
        if os.path.exists(out): shutil.rmtree(out)
        os.rename(tmp, out)
        say(f"band {b}: merged into {out}")


if __name__ == "__main__":
    main()
