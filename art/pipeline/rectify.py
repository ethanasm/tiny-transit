"""Ground-plane homography from a Google Earth frame (perspective) to a parallel oblique view.

Camera: looking along the heading, tilted T from straight down, R metres from the target, which sits
at the viewport centre. Frame px (cropped) -> parallel px with the same scale S at every depth:
  X = S * l,  Y_down = -S * cos(T) * d     (l metres right, d metres forward, ground at target height)
"""
import numpy as np
S = 10.0                       # px per metre across, at the target
R = 3740.0                     # camera distance (Google Earth "d")
TILT = np.radians(45.0)
CX, CY = 1568.0, 1552.0        # target in cropped frame px (viewport 3136x3300 centre, crop top 98)
F = S * R                      # focal length in px

def H_frame_to_par(r=R):
    """3x3 homography: frame px (x, y) -> parallel px (X, Y), both relative to the target, Y down."""
    f = S * r; c, s = np.cos(TILT), np.sin(TILT)
    # frame: x = f l / (r + d s), yu = f d c / (r + d s) with yu = -(y - CY)
    # inverse: d = yu r / (f c - yu s), l = x (r + d s) / f = x r c / (f c - yu s)
    # X = S l, Yd = -S c d  =>  X = S r c x / (f c - yu s), Yd = -S c r yu / (f c - yu s)
    # with yu = -y': denominator f c + s y'
    A = np.array([[S * r * c, 0, 0], [0, S * c * r, 0], [0, s, f * c]], float)
    Tin = np.array([[1, 0, -CX], [0, 1, -CY], [0, 0, 1]], float)
    return A @ Tin

def apply(H, pts):
    p = np.c_[pts, np.ones(len(pts))] @ H.T
    return p[:, :2] / p[:, 2:]
