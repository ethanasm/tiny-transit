"""Georeference the joined canvas.

The canvas is a parallel oblique projection, so a 3D point (E, N, h) lands at
    X = a0 E + a1 N + b0,     Y = a3 E + a4 N + b1 - k h
Each frame's target is such a point: its lat/lon and the altitude in its Google Earth URL sit at the
frame centre, and layout.json says where that centre is on the canvas. A least-squares fit over all
targets gives the affine and k. Flattening the ground relief (Y + k * (h_ground - h0)) then leaves a
plain affine from metres east/north to px, which is what MapManifest.georef holds.
"""
import json, math, os
import numpy as np
from scipy.interpolate import RegularGridInterpolator

M_LAT, M_LON = 110_540, 111_320          # as in shared/src/project.ts


def targets():
    out = {}
    for c in json.load(open("spine/captures.json"))["caps"]:
        alt = float(c["url"].split("@")[1].split(",")[2].rstrip("a"))
        out[f"c{c['i']:02d}"] = (c["lat"], c["lon"], alt)
    for path in ("side/captures.json", "side/captures_wf.json"):
        if not os.path.exists(path): continue
        for c in json.load(open(path))["caps"]:
            alt = float(c["url"].split("@")[1].split(",")[2].rstrip("a"))
            out[c["name"]] = (c["lat"], c["lon"], alt)
    return out


def to_en(origin, lat, lon):
    return ((lon - origin[1]) * M_LON * math.cos(math.radians(origin[0])), (lat - origin[0]) * M_LAT)


class Dem:
    """Bare-earth height from the 80 m grid in camera axes (map/dem.json)."""
    def __init__(self, path="map/dem.json"):
        d = json.load(open(path))
        self.o = d["origin"]; ls, ds = d["ls"], d["ds"]
        g = np.array([[d["h"].get(f"{l},{dd}", np.nan) for l in ls] for dd in ds])
        if np.isnan(g).any():          # fill gaps by scattered interpolation over known grid points and frame targets
            from scipy.interpolate import griddata
            self.H0, self.R0 = math.radians(225.3), math.radians(315.3)
            pts, vals = [], []
            for dd_i, dd in enumerate(ds):
                for l_i, l in enumerate(ls):
                    if not np.isnan(g[dd_i, l_i]): pts.append((dd, l)); vals.append(g[dd_i, l_i])
            for lat, lon, alt in targets().values():
                e, n = to_en(self.o, lat, lon)
                pts.append((e * math.sin(self.H0) + n * math.cos(self.H0), e * math.sin(self.R0) + n * math.cos(self.R0))); vals.append(alt)
            DD, LL = np.meshgrid(np.array(ds, float), np.array(ls, float), indexing="ij")
            lin = griddata(np.array(pts), np.array(vals), (DD, LL), method="linear")
            near = griddata(np.array(pts), np.array(vals), (DD, LL), method="nearest")
            g = np.where(np.isnan(g), np.where(np.isnan(lin), near, lin), g)
            print(f"DEM: {np.isnan(np.array([[d['h'].get(f'{l},{dd}', np.nan) for l in ls] for dd in ds])).mean():.0%} of grid interpolated")
        self.f = RegularGridInterpolator((np.array(ds, float), np.array(ls, float)), g, bounds_error=False, fill_value=None)
        self.H, self.R = math.radians(225.3), math.radians(315.3)

    def at_latlon(self, lat, lon):
        e, n = to_en(self.o, np.asarray(lat), np.asarray(lon))
        l = e * math.sin(self.R) + n * math.cos(self.R)
        d = e * math.sin(self.H) + n * math.cos(self.H)
        return self.f(np.stack([d, l], -1))


def fit(layout, origin):
    tg = targets()
    P = {f["name"]: (f["x"], f["y"]) for f in layout["frames"]}
    names = [n for n in P if n in tg]
    E = np.array([to_en(origin, tg[n][0], tg[n][1]) for n in names]); h = np.array([tg[n][2] for n in names])
    X = np.array([P[n][0] for n in names]); Y = np.array([P[n][1] for n in names])
    A = np.c_[E, np.ones(len(names))]
    ax, *_ = np.linalg.lstsq(A, X, rcond=None)
    Ay = np.c_[E, np.ones(len(names)), -h]
    ay, *_ = np.linalg.lstsq(Ay, Y, rcond=None)
    rx = A @ ax - X; ry = Ay @ ay - Y
    return {"ax": ax, "ay": ay[:3], "k": ay[3], "names": names, "rx": rx, "ry": ry}
