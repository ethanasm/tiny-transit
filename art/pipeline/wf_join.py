"""Join the waterfront frames onto the finished spine without one giant canvas in memory while the model runs.
  wf_join.py crop SPINE_JOIN OUT_DIR ROWS     the last ROWS canvas rows of a join, as a join dir (--base for compose)
  wf_join.py merge SPINE_JOIN BAR_JOIN OUT    one canvas: the spine join with the bar join laid over it (no model)
The bar join already blends into the spine inside the cropped rows, so the merge just copies it in."""
import json, os, sys
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None


def crop(sd, od, rows):
    os.makedirs(od, exist_ok=True)
    c = json.load(open(f"{sd}/canvas.json")); im = Image.open(f"{sd}/joined.png").convert("RGB")
    y = max(0, im.height - rows)
    im.crop((0, y, im.width, im.height)).save(f"{od}/joined.png")
    np.save(f"{od}/valid.npy", np.load(f"{sd}/valid.npy", mmap_mode="r")[y:])
    json.dump({"x0": c["x0"], "y0": c["y0"] + y, "w": im.width, "h": im.height - y, "frames": []}, open(f"{od}/canvas.json", "w"))
    print(f"base crop rows {y}..{im.height}")


def merge(sd, bd, od):
    os.makedirs(od, exist_ok=True)
    s, b = json.load(open(f"{sd}/canvas.json")), json.load(open(f"{bd}/canvas.json"))
    X0, Y0 = min(s["x0"], b["x0"]), min(s["y0"], b["y0"])
    X1, Y1 = max(s["x0"] + s["w"], b["x0"] + b["w"]), max(s["y0"] + s["h"], b["y0"] + b["h"])
    W, H = X1 - X0, Y1 - Y0
    print(f"merged canvas {W} x {H}", flush=True)
    out = np.zeros((H, W, 3), np.uint8); ok = np.zeros((H, W), bool)
    for d, c in ((sd, s), (bd, b)):          # bar last: it wins where both have art
        a = np.asarray(Image.open(f"{d}/joined.png").convert("RGB")); v = np.load(f"{d}/valid.npy")
        x, y = c["x0"] - X0, c["y0"] - Y0
        sl = (slice(y, y + a.shape[0]), slice(x, x + a.shape[1]))
        out[sl] = np.where(v[..., None], a, out[sl]); ok[sl] |= v
        del a, v
    Image.fromarray(out).save(f"{od}/joined.png"); np.save(f"{od}/valid.npy", ok)
    json.dump({"x0": int(X0), "y0": int(Y0), "w": int(W), "h": int(H), "frames": []}, open(f"{od}/canvas.json", "w"))


if __name__ == "__main__":
    if sys.argv[1] == "crop": crop(sys.argv[2], sys.argv[3], int(sys.argv[4]))
    else: merge(sys.argv[2], sys.argv[3], sys.argv[4])
