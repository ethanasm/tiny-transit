"""Open-water handling for waterfront frames. The model has no idea a flat dark teal is water and fills it with
city, so: before drawing, paint the bay flat stylised water in the prepared photo (prep) and skip tiles that are
all water; after healing, paint the water flat again so whatever the model did at the shore is replaced.
  water_frame.py mask RAW.png OUT_MASK.png   (255 = open water, from the photo's colour; piers and boats stay 0)
  water_frame.py paint IMG.png MASK.png OUT.png [RAW.png]
With RAW (the photo), pier and wharf pixels the model painted as water (concrete in the photo, blue in the
art, near the water) are put back as flat pier concrete."""
import sys
import numpy as np, cv2
from PIL import Image
from scipy import ndimage as ndi
WATER = np.array([118, 178, 204], np.float32)       # flat illustrated bay colour; the page animates ripples over it
PIER = np.array([200, 198, 192], np.float32)        # flat light concrete, like the art's sidewalks


def mask(raw):
    im = np.asarray(Image.open(raw).convert("RGB")); H, W = im.shape[:2]
    sm = cv2.resize(im, (W // 2, H // 2), interpolation=cv2.INTER_AREA)
    hsv = cv2.cvtColor(cv2.GaussianBlur(sm, (5, 5), 0), cv2.COLOR_RGB2HSV).astype(np.int32)
    w = (hsv[..., 0] >= 85) & (hsv[..., 0] <= 103) & (hsv[..., 1] >= 110) & (hsv[..., 2] >= 40) & (hsv[..., 2] <= 130)
    w = ndi.binary_opening(w, iterations=2); w = ndi.binary_closing(w, iterations=3)
    lab, n = ndi.label(w)
    if n:   # the bay is one big body; dark glass towers give small teal patches
        sizes = ndi.sum(w, lab, range(1, n + 1)); keep = np.zeros(n + 1, bool); keep[1:] = sizes >= 30000; w = keep[lab]
    # boat wakes and foam are paler teal: take them in only within a few px of the water, since shadowed
    # roofs and the bridge's shadow are pale teal too (boats, grey or white, stay out)
    pale = (hsv[..., 0] >= 80) & (hsv[..., 0] <= 105) & (hsv[..., 1] >= 70) & (hsv[..., 2] <= 200)
    w = w | (pale & ndi.binary_dilation(w, iterations=8))
    holes = ndi.binary_fill_holes(w) & ~w            # small enclosed teal-ish gaps (wake streaks) get filled
    hl, hn = ndi.label(holes)
    if hn:
        hs = ndi.sum(holes, hl, range(1, hn + 1)); hsat = ndi.mean(hsv[..., 1], hl, range(1, hn + 1))
        fill = np.zeros(hn + 1, bool); fill[1:] = (hs < 3000) & (hsat >= 55); w = w | fill[hl]
    w = ndi.binary_erosion(w, iterations=1)     # keep a pixel of shore so pier edges are the model's
    return cv2.resize(w.astype(np.uint8) * 255, (W, H), interpolation=cv2.INTER_LINEAR)


def paint(img, m, raw=None):
    a = np.asarray(Image.open(img).convert("RGB")).astype(np.float32)
    wm = np.asarray(Image.open(m).convert("L"))
    if wm.shape[:2] != a.shape[:2]: raise SystemExit(f"mask {wm.shape[:2]} does not match image {a.shape[:2]}")
    if raw is not None:
        ph = cv2.cvtColor(cv2.GaussianBlur(np.asarray(Image.open(raw).convert("RGB")), (5, 5), 0), cv2.COLOR_RGB2HSV).astype(np.int32)
        ar = cv2.cvtColor(np.clip(a, 0, 255).astype(np.uint8), cv2.COLOR_RGB2HSV).astype(np.int32)
        near = ndi.binary_dilation(wm > 127, iterations=60)
        warm = (ph[..., 0] < 40) | (ph[..., 0] > 150) | (ph[..., 1] < 25)      # grey or tan, not teal
        concrete = warm & (ph[..., 1] < 90) & (ph[..., 2] > 90)
        foam = (ph[..., 0] >= 75) & (ph[..., 0] <= 105) & (ph[..., 1] >= 20) & (ph[..., 2] > 90)   # wakes
        bluish = (ar[..., 0] >= 85) & (ar[..., 0] <= 112) & (ar[..., 1] >= 25)
        fix = ndi.binary_opening(near & (wm <= 127) & concrete & bluish, iterations=1)
        f = cv2.GaussianBlur(fix.astype(np.float32), (0, 0), 1.0)[..., None]
        a = a * (1 - f) + PIER * f
        print(f"pier px put back: {fix.mean() * 100:.2f}%")
        # wakes and foam next to boats are teal in the photo; where the model drew grass or water there, it is water
        wake = ((ph[..., 0] >= 80) & (ph[..., 0] <= 108) & (ph[..., 1] >= 70)) | foam
        drawn = bluish | ((ar[..., 0] >= 30) & (ar[..., 0] < 88) & (ar[..., 1] >= 60))
        extra = ndi.binary_opening(near & (wm <= 127) & wake & drawn & ~fix, iterations=2)
        # big patches of drawn grass out on the water (white foam in the photo) are water too; pier trees are small
        green = (wm <= 127) & (ar[..., 0] >= 30) & (ar[..., 0] < 88) & (ar[..., 1] >= 35) & (ph[..., 0] >= 75) & (ph[..., 0] <= 110)
        gl, gn = ndi.label(ndi.binary_opening(green, iterations=2))
        if gn:   # big, touching the water, and teal or foam in the photo (not a park on land)
            idx = range(1, gn + 1)
            gs = ndi.sum(np.ones_like(gl), gl, idx); touch = ndi.maximum(near.astype(np.uint8), gl, idx)
            big = np.zeros(gn + 1, bool); big[1:] = (gs > 4000) & (np.asarray(touch) > 0)
            extra |= ndi.binary_dilation(big[gl], iterations=3) & ~fix
        wm = np.maximum(wm, (extra * 255).astype(np.uint8))
        print(f"wake px made water: {extra.mean() * 100:.2f}%")
    mm = cv2.GaussianBlur(wm.astype(np.float32) / 255, (0, 0), 1.2)[..., None]
    return Image.fromarray(np.clip(a * (1 - mm) + WATER * mm + 0.5, 0, 255).astype(np.uint8))


if __name__ == "__main__":
    if sys.argv[1] == "mask":
        m = mask(sys.argv[2]); Image.fromarray(m).save(sys.argv[3]); print(f"water {(m > 127).mean() * 100:.0f}%")
    else:
        paint(sys.argv[2], sys.argv[3], sys.argv[5] if len(sys.argv) > 5 else None).save(sys.argv[4])
