"""Smooth tone matching for overlapping drawn tiles.

Each tile gets a smooth multiplicative correction field (not one gain), so that wherever tiles
overlap they agree on low-frequency colour, while the middle of every tile is left as drawn.
Target = feathered mean of the tiles' low-frequency log colour, ignoring pixels where a tile drew
different content from its neighbours (a car in one, road in the other).

tiles: list of (array HxWx3 float32 0-255, x, y) on a shared canvas. Returns corrected arrays.
"""
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

DS = 4            # work at 1/DS resolution for the fields
SIGMA = 25        # low-res px (= 100 full px): what counts as tone rather than detail
FINE = 1.5        # low-res px: scale at which content disagreement is judged
AGREE = 0.18      # log units: disagreement at which a pixel stops counting


def _down(a):
    h, w = a.shape[0] // DS, a.shape[1] // DS
    return np.asarray(Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).resize((w, h), Image.BOX), np.float32)


def _tent(h, w):
    y = (np.arange(h) + 0.5) / h
    x = (np.arange(w) + 0.5) / w
    return (np.minimum(y, 1 - y)[:, None] * np.minimum(x, 1 - x)[None, :]).astype(np.float32) * 4 + 1e-6


def match(tiles, iters=2):
    out = [t[0] for t in tiles]
    for _ in range(iters):
        out = _match_once([(o, t[1], t[2]) for o, t in zip(out, tiles)])
    return out


def _match_once(tiles):
    x0 = min(t[1] for t in tiles); y0 = min(t[2] for t in tiles)
    W = max(t[1] + t[0].shape[1] for t in tiles) - x0
    H = max(t[2] + t[0].shape[0] for t in tiles) - y0
    cw, ch = W // DS + 2, H // DS + 2
    logs, boxes, fines = [], [], []
    num_f = np.zeros((ch, cw, 3), np.float32); den_f = np.zeros((ch, cw, 1), np.float32)
    for a, x, y in tiles:
        l = np.log(_down(a) + 8.0)
        h, w = l.shape[:2]
        bx, by = (x - x0) // DS, (y - y0) // DS
        f = gaussian_filter(l, (FINE, FINE, 0))
        wt = _tent(h, w)[..., None]
        num_f[by:by + h, bx:bx + w] += f * wt; den_f[by:by + h, bx:bx + w] += wt
        logs.append(l); boxes.append((bx, by, w, h)); fines.append(f)
    cons_f = num_f / np.maximum(den_f, 1e-6)
    lows = []
    num = np.zeros((ch, cw, 3), np.float32); den = np.zeros((ch, cw, 1), np.float32)
    for l, (bx, by, w, h), f in zip(logs, boxes, fines):
        dis = np.abs(f - cons_f[by:by + h, bx:bx + w]).sum(-1)
        m = np.exp(-(dis / AGREE) ** 2)[..., None].astype(np.float32)
        lo = gaussian_filter(l * m, (SIGMA, SIGMA, 0)) / np.maximum(gaussian_filter(m, (SIGMA, SIGMA, 0)), 1e-3)
        wt = _tent(h, w)[..., None]
        num[by:by + h, bx:bx + w] += lo * wt; den[by:by + h, bx:bx + w] += wt
        lows.append(lo)
    target = num / np.maximum(den, 1e-6)
    res = []
    for (a, x, y), lo, (bx, by, w, h) in zip(tiles, lows, boxes):
        corr = target[by:by + h, bx:bx + w] - lo
        corr = gaussian_filter(corr, (SIGMA / 2, SIGMA / 2, 0))
        corr = np.clip(corr, -0.25, 0.25)
        full = np.stack([np.asarray(Image.fromarray(corr[..., c]).resize((a.shape[1], a.shape[0]), Image.BILINEAR)) for c in range(3)], -1)
        res.append(np.clip((a + 8.0) * np.exp(full) - 8.0, 0, 255).astype(np.float32))
    return res
