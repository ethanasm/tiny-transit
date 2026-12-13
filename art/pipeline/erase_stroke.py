"""Erase thin straight red strokes the model left over buildings (a leftover lane line, 2-10 px wide, running
straight across facades). Inside the box, red pixels that form a vertical run of at least 60 px with no red
6 px either side are filled row by row from the colours just left and right of the stroke.
  erase_stroke.py JOINED.png x0 y0 x1 y1 [x0 y0 x1 y1 ...]      (canvas px; edits in place, keeps *_before_stroke.png)"""
import os, shutil, sys
import numpy as np, cv2
from PIL import Image
Image.MAX_IMAGE_PIXELS = None


def erase(a, X0, Y0, X1, Y1):
    P = 24     # judge thinness on a padded box, so a wide red area cut by the box edge does not look thin
    px0, px1 = max(X0 - P, 0), min(X1 + P, a.shape[1])
    r = a[Y0:Y1, px0:px1].astype(np.int16)
    red = (r[..., 0] - r[..., 1] > 60) & (r[..., 0] - r[..., 2] > 60)
    thin = red.copy(); thin[:, 6:-6] &= ~red[:, :-12] & ~red[:, 12:]; thin[:, :6] = thin[:, -6:] = False
    line = cv2.boxFilter(thin.astype(np.float32), -1, (1, 61), normalize=True) > 0.5
    line = (line & red)[:, X0 - px0:X1 - px0]
    n = 0
    for yy in np.where(line.any(1))[0]:
        y = yy + Y0; xs = np.where(line[yy])[0] + X0
        row = a[y].astype(np.int16); redish = (row[:, 0] - row[:, 1] > 30) & (row[:, 0] - row[:, 2] > 30)
        xl, xr = xs.min(), xs.max()
        while xl > max(X0 - P, 1) and redish[xl - 1]: xl -= 1
        while xr < min(X1 + P, a.shape[1]) - 1 and redish[xr + 1]: xr += 1
        xl, xr = xl - 2, xr + 2
        if xr - xl > 16 or xl < 0 or xr >= a.shape[1]: continue      # not a thin stroke on this row
        t = np.linspace(0, 1, xr - xl + 1)[1:-1, None]
        a[y, xl + 1:xr] = np.clip(a[y, xl] * (1 - t) + a[y, xr] * t + 0.5, 0, 255).astype(np.uint8); n += 1
    return n


if __name__ == "__main__":
    p = sys.argv[1]; boxes = list(map(int, sys.argv[2:]))
    bk = p.replace(".png", "_before_stroke.png")
    if not os.path.exists(bk): shutil.copy(p, bk)
    a = np.array(Image.open(p).convert("RGB"))
    for i in range(0, len(boxes), 4):
        print(f"box {boxes[i:i + 4]}: {erase(a, *boxes[i:i + 4])} rows filled")
    Image.fromarray(a).save(p)
