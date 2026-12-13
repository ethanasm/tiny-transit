"""Hand fixes on a frame, in frame px: fill a drawn polygon from elsewhere in the same art.
  hand_fix.py IN.png OUT.png OP POLY [DX,DY] [OP POLY [DX,DY] ...]
POLY is x,y:x,y:x,y... (three or more points).
  copy POLY DX,DY   each px in the polygon takes the px at (x+DX, y+DY): carry a strip of road, kerb or
                    path over a broken piece, keeping its texture and edges, from a clean stretch of the
                    same thing nearby along its own direction.
  warp POLY X1,Y1 X2,Y2 DX1,DY1 DX2,DY2
                    copy with an offset that runs in a straight ramp from DX1,DY1 at (X1,Y1) to DX2,DY2 at
                    (X2,Y2) (bilinear): carry a line, kerb or median edge along a street that bends or meets
                    another tile's street at a slightly different angle, e.g. take one clean cross-section
                    of a lane and lay it along the other tile's kerb.
  paint POLY X1,Y1 X2,Y2
                    repaint a grey surface (road asphalt) in another tile's paint: A and B are the median colours of
                    the 5x5 px at (X1,Y1), on the grey to change, and (X2,Y2), on the paint to use. Each grey px in
                    the polygon (low colour, brightness between dark outlines and white markings) becomes B scaled
                    by its brightness over A's, so shadows stay shadows; white lines, outlines and other colours
                    are left (soft weights, so their anti-aliased edges blend). With a coloured A (a red road
                    to make grey), the px of A's hue are taken instead, at any brightness.
  inpaint POLY      fill the polygon from its border (small specks only; it blurs anything wide).
  grad POLY X1,Y1 X2,Y2
                    even out a tone step or a cut lane end: the polygon's broad colour becomes a straight
                    ramp from the surface colour at (X1,Y1) to the colour at (X2,Y2), both picked on clean
                    surface, and its own fine detail (lines, edges, texture) is kept on top, except red
                    paint, which is dropped so a cut lane end becomes the surface.
  tint POLY X1,Y1 X2,Y2 X3,Y3
                    match one tile's paint to the other's: A and B are the median colours of the 5x5 px at
                    (X1,Y1), on the version to change, and (X2,Y2), on the one to keep (pick both on the same
                    surface, e.g. inside one lane). Each px in the polygon is scaled per channel by a gain
                    that is B/A at (X1,Y1) and fades in a straight ramp to 1 at (X3,Y3). Detail and edges
                    stay; only the tint moves.
The edge of each fill is feathered over FEATHER px (env, default 0.7): widen it where the surface around
the polygon is a little off the fill's tone. Ops apply in order, each on the result of the last."""
import os, sys
import numpy as np, cv2
from PIL import Image


def poly(s):
    return np.array([[int(v) for v in p.split(",")] for p in s.split(":")], np.int32)


def main():
    a = np.array(Image.open(sys.argv[1]).convert("RGB")); args = sys.argv[3:]; i = 0
    H, W = a.shape[:2]
    while i < len(args):
        op, pts = args[i], poly(args[i + 1]); i += 2
        m = np.zeros((H, W), np.uint8); cv2.fillPoly(m, [pts], 1)
        if op == "copy":
            dx, dy = map(int, args[i].split(",")); i += 1
            M = np.float32([[1, 0, dx], [0, 1, dy]])
            src = cv2.warpAffine(a, M, (W, H), flags=cv2.INTER_NEAREST | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REFLECT)
        elif op == "grad":
            (x1, y1), (x2, y2) = [tuple(map(int, v.split(","))) for v in args[i:i + 2]]; i += 2
            f = a.astype(np.float32); low = cv2.GaussianBlur(f, (0, 0), 4); det = f - low
            r = a.astype(int); red = (r[..., 0] > r[..., 1] + 50) & (r[..., 0] > r[..., 2] + 40)
            det[cv2.dilate(red.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)] = 0
            c1 = cv2.GaussianBlur(f, (0, 0), 6)[y1, x1]; c2 = cv2.GaussianBlur(f, (0, 0), 6)[y2, x2]
            yy, xx = np.mgrid[:H, :W]; v = np.array([x2 - x1, y2 - y1], float)
            t = np.clip(((xx - x1) * v[0] + (yy - y1) * v[1]) / (v @ v), 0, 1)[..., None]
            src = np.clip(c1 * (1 - t) + c2 * t + det, 0, 255)
        elif op == "tint":
            (x1, y1), (x2, y2), (x3, y3) = [tuple(map(int, v.split(","))) for v in args[i:i + 3]]; i += 3
            A = np.median(a[y1 - 2:y1 + 3, x1 - 2:x1 + 3].reshape(-1, 3), 0) + 1
            B = np.median(a[y2 - 2:y2 + 3, x2 - 2:x2 + 3].reshape(-1, 3), 0) + 1
            yy, xx = np.mgrid[:H, :W]; v = np.array([x3 - x1, y3 - y1], float)
            t = np.clip(((xx - x1) * v[0] + (yy - y1) * v[1]) / (v @ v), 0, 1)[..., None]
            src = np.clip(a.astype(np.float32) * ((B / A) * (1 - t) + t), 0, 255)
        elif op == "warp":
            (x1, y1), (x2, y2), (u1, v1), (u2, v2) = [tuple(map(float, v.split(","))) for v in args[i:i + 4]]; i += 4
            yy, xx = np.mgrid[:H, :W].astype(np.float32); d = np.array([x2 - x1, y2 - y1])
            t = np.clip(((xx - x1) * d[0] + (yy - y1) * d[1]) / (d @ d), 0, 1)
            src = cv2.remap(a, (xx + u1 + (u2 - u1) * t).astype(np.float32), (yy + v1 + (v2 - v1) * t).astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
        elif op == "paint":
            (x1, y1), (x2, y2) = [tuple(map(int, v.split(","))) for v in args[i:i + 2]]; i += 2
            A = np.median(a[y1 - 2:y1 + 3, x1 - 2:x1 + 3].reshape(-1, 3), 0); B = np.median(a[y2 - 2:y2 + 3, x2 - 2:x2 + 3].reshape(-1, 3), 0)
            f = a.astype(np.float32); lum = f.mean(-1); chroma = f.max(-1) - f.min(-1)
            if A.max() - A.min() < 40:     # grey to paint: low-colour px between outlines and white markings
                wg = np.clip((40 - chroma) / 20, 0, 1) * np.clip((lum - 55) / 20, 0, 1) * np.clip((222 - lum) / 20, 0, 1)
            else:                          # paint to grey (or other): px of A's hue, at any brightness
                n = f / np.maximum(lum, 1)[..., None]; nA = A / max(A.mean(), 1)
                wg = np.clip(1 - np.linalg.norm(n - nA, axis=-1) / 0.6, 0, 1) * np.clip((lum - 25) / 15, 0, 1)
            src = f * (1 - wg[..., None]) + wg[..., None] * np.clip(B * (lum / max(A.mean(), 1))[..., None], 0, 255)
        elif op == "inpaint":
            src = cv2.inpaint(a, m, 5, cv2.INPAINT_TELEA)
        else:
            sys.exit(f"unknown op {op}")
        w = cv2.GaussianBlur(m.astype(np.float32), (0, 0), float(os.environ.get("FEATHER", 0.7)))[..., None]
        a = (src * w + a * (1 - w)).round().astype(np.uint8)
        print(f"{op}: {int(m.sum())} px")
    Image.fromarray(a).save(sys.argv[2])


if __name__ == "__main__":
    main()
