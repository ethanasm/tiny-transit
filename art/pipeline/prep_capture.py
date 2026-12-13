"""Shadow removal, second approach: inside deep shadow, throw away the low-frequency light and colour
(blotchy after any lift) and rebuild the ground as flat neutral asphalt grey plus the fine detail
(lane lines, cars, kerbs) amplified. Lit areas are untouched.  usage: deshadow2.py IN OUT [street_half_width_px [street_centre_x]]"""
import sys
import numpy as np
from PIL import Image, ImageFilter
im = Image.open(sys.argv[1]).convert("RGB")
raw = np.asarray(im.convert("LAB"))
L, A, B = raw[..., 0].astype(float), raw[..., 1].view(np.int8).astype(float), raw[..., 2].view(np.int8).astype(float)
blur = lambda x, r: np.asarray(Image.fromarray(np.clip(x, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r))).astype(float)
m = np.clip((115 - blur(L, 28)) / 40, 0, 1); m = blur(m * 255, 6) / 255
# Only the main street gets this treatment. It runs up the middle of every capture; dark roofs and dark
# facades elsewhere are really dark and must stay that way. Third argument: half-width of the street in px.
half = float(sys.argv[3]) if len(sys.argv) > 3 else 230.0
cx = float(sys.argv[4]) if len(sys.argv) > 4 else L.shape[1] / 2      # fourth argument: x of the street centreline
xs = np.abs(np.arange(L.shape[1]) - cx)
street = np.clip((half + 30 - xs) / 30, 0, 1)[None, :] * np.ones_like(L)
m = m * street
low = blur(L, 9)
detail = (L - low) * np.clip(118 / np.maximum(low, 20), 1, 4.5) * 0.8
flat = np.clip(146 + detail, 0, 255)
# Painted red lanes lose all colour in deep shadow. The street runs straight up the image, so a column that
# is red paint where the sun reaches it is red paint in the shadow too: carry the colour down the column.
lit = (m < 0.1) & (L > 60) & (L < 200)
isred = lit & (A > 14) & (B > 0)
frac = isred.sum(0) / np.maximum(lit.sum(0), 1)
frac = np.convolve(frac, np.ones(9) / 9, mode="same")
col = np.clip((frac - 0.18) / 0.12, 0, 1)[None, :] * np.ones_like(L)
hot = lit & (A > 22)
if hot.sum() < 500: hot = np.ones_like(lit); col = col * 0          # no red paint in this capture
ra, rb, rl = np.median(A[hot]), np.median(B[hot]), np.median(L[hot])
k = m * col                                                # where to repaint as red lane
L2 = L * (1 - m) + flat * m
L2 = L2 * (1 - k) + np.clip(rl + detail * 0.8, 0, 255) * k
A2 = A * (1 - m) + ra * k
B2 = B * (1 - m) + rb * k
print(f"red columns: {np.flatnonzero(col[0] > 0.5).min() if (col[0] > 0.5).any() else None}..{np.flatnonzero(col[0] > 0.5).max() if (col[0] > 0.5).any() else None}, lit red L {rl:.0f} a {ra:.0f} b {rb:.0f}")
# Stained concrete and track beds are faintly warm, and the model paints anything warm on a road as a red
# lane. On the street, pull weak colour to neutral grey; real red paint (a* around 20 and up) is left alone.
weak = street * np.clip((13 - A2) / 4, 0, 1) * np.clip((A2 + 8) / 4, 0, 1) * np.clip((20 - np.abs(B2)) / 5, 0, 1) * (1 - np.clip(-A2 / 12, 0, 1) * (B2 > 8))
A2, B2 = A2 * (1 - 0.9 * weak), B2 * (1 - 0.9 * weak)
sb = lambda x: np.clip(x, -128, 127).astype(np.int8).view(np.uint8)
Image.fromarray(np.stack([np.clip(L2, 0, 255).astype(np.uint8), sb(A2), sb(B2)], -1), "LAB").convert("RGB").save(sys.argv[2])
print(f"shadow share {(m > 0.5).mean():.0%}")
