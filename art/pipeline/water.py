"""Water mask for the map. The waterfront frames have their open water painted one flat colour
(water_frame.py, WATER), so the mask is simply where the art is that colour, in large connected areas
(a stray blue roof or pool drops out), with a feathered shore.

Writes MAP_DIR/water.png (8-bit grey at 1/SCALE of the full map; 255 = open water, 0 = land; soft values at
the shore) and water.json describing it.
  water.py MAP_DIR [--scale 4]"""
import json, math, os, sys
import numpy as np, cv2
from PIL import Image
from scipy import ndimage as ndi
Image.MAX_IMAGE_PIXELS = None
WATER = np.array([118, 178, 204], np.float32)     # side/water_frame.py paints this


def main():
    md = sys.argv[1]
    SC = int(sys.argv[sys.argv.index("--scale") + 1]) if "--scale" in sys.argv else 4
    m = json.load(open(f"{md}/manifest.json")); lv = m["levels"][0]; T = m["tileSize"]
    w, h = -(-m["width"] // SC), -(-m["height"] // SC)
    small = np.zeros((h, w, 3), np.uint8); ts = T // SC
    for r in range(lv["rows"]):
        for c in range(lv["cols"]):
            t = Image.open(f"{md}/z0/{c}_{r}.jpg").convert("RGB")
            t = np.asarray(t.resize((max(1, t.width // SC), max(1, t.height // SC)), Image.BOX))
            small[r * ts:r * ts + t.shape[0], c * ts:c * ts + t.shape[1]] = t[:h - r * ts, :w - c * ts]
    d = np.abs(small.astype(np.float32) - WATER).sum(-1)
    water = ndi.binary_opening(d < 24, iterations=1)
    lab, n = ndi.label(water)
    if n:
        sizes = ndi.sum(water, lab, range(1, n + 1))
        keep = np.zeros(n + 1, bool); keep[1:] = sizes >= 2000      # px at 1/4 scale: about 1 ha
        water = keep[lab]
    soft = cv2.GaussianBlur(water.astype(np.float32), (0, 0), 0.8)
    out = np.clip(soft * 255 + 0.5, 0, 255).astype(np.uint8)
    Image.fromarray(out).save(f"{md}/water.png", optimize=True)
    json.dump({"path": "map/water.png", "scale": SC,
               "units": "255 = open water, 0 = land (piers are land); values between are the feathered shore",
               "use": "map px (x, y): water[floor(y / scale)][floor(x / scale)] / 255; outside the image: not water",
               "colour": "the art paints open water flat RGB(118, 178, 204); this mask is where it does"},
              open(f"{md}/water.json", "w"), indent=2)
    print(f"water {out.shape[1]}x{out.shape[0]}, {os.path.getsize(f'{md}/water.png') / 1024:.0f} KB, {(out > 127).mean() * 100:.1f}% water")


if __name__ == "__main__":
    main()
