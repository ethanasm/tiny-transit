"""I-80 in the oblique z0 grid, from DataSF centerlines and the corridor survey.

The freeway file models lane groups as separate street segments, including
both decks of the bridge. Trace continuous roadways through their common
endpoints so dashes, shoulders and curves have a single phase across blocks.
"""

from functools import lru_cache

import cv2
import numpy as np
from scipy.interpolate import CubicSpline
from scipy.spatial import cKDTree

from bay_bridge import axis

INK = (62, 76, 89)
STEEL = (122, 136, 144)
RIM = (231, 226, 204)
WHITE = (255, 248, 218)
YELLOW = (241, 196, 102)
ROAD = (102, 113, 128)
BUS = (69, 82, 97)
FLAT = np.array([1, 0.707])


class Deck:
    def __init__(self, points, width, lanes, *, bus=False, ends=(), mark=(0, 0)):
        # Fit in the plane of the road before foreshortening. Keep the same
        # tangent and rail separation through the curves as along the straights.
        p = np.asarray(points) / FLAT
        length = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
        spline = CubicSpline(length, p, bc_type="natural")
        d = np.linspace(0, length[-1], round(length[-1] / 3) + 1)
        self.xy = spline(d) * FLAT
        tangent = spline(d, 1)
        self.normal = (
            tangent[:, [1, 0]]
            * [-1, 1]
            * FLAT
            / np.linalg.norm(tangent, axis=1)[:, None]
        )
        self.width = np.interp(d, length, np.broadcast_to(width, length.shape))[:, None]
        self.bus = bus
        self.ends = ends
        # Pull ramp paint back behind the stop bar and taper at merges.
        start = 30 if "start" in ends else mark[0]
        end = 30 if "end" in ends else mark[1]
        self.mark = (d >= start) & (d <= d[-1] - end)
        self.lanes = lanes
        self.lo, self.hi = self.xy.min(0) - 200, self.xy.max(0) + 200
        # Street ramps touch down before the crosswalk. The through roadway
        # and its transverse beams stay on top of the lower deck.
        self.elevation = np.ones_like(d)
        if "start" in ends:
            self.elevation = np.minimum(self.elevation, np.clip((d - 30) / 280, 0, 1))
        if "end" in ends:
            self.elevation = np.minimum(
                self.elevation, np.clip((d[-1] - d - 30) / 280, 0, 1)
            )

    def offset(self, n):
        return self.xy + self.normal * n


@lru_cache(maxsize=1)
def approaches():
    # Eastbound lanes descend below the westbound deck. Ramps first, then
    # through lanes, so their lane lines take precedence through the merges.
    lower = [
        Deck(
            [(4490, 17553), (4585, 17490), (4716, 17332), (4792, 17080), (4868, 16304)],
            33,
            2,
            ends=("start",),
            mark=(0, 855),
        ),
        Deck(
            [
                (4445, 16376),
                (4780, 16575),
                (4955, 16744),
                (5000, 16990),
                (5001, 17580),
                (4960, 17820),
                (4913, 18060),
            ],
            30,
            2,
            mark=(205, 380),
        ),
        # The loop passes under the main deck on its way to Harrison.
        Deck(
            [
                (5018, 20740),
                (4935, 20513),
                (4780, 20428),
                (4615, 20465),
                (4518, 20571),
                (4523, 20850),
                (4592, 21160),
                (4706, 21352),
                (5264, 21565),
                (5420, 21605),
                (5625, 21622),
            ],
            33,
            2,
            ends=("end",),
        ),
        Deck(
            [(5614, 20556), (5270, 20800), (5075, 21003), (4940, 21202), (4860, 21370)],
            29,
            2,
            ends=("start",),
        ),
        Deck(
            [
                (5615, 21128),
                (5466, 21064),
                (5270, 21040),
                (5095, 21081),
                (4950, 21200),
                (4860, 21370),
            ],
            26,
            2,
            ends=("start",),
        ),
        Deck(
            [(4868, 16304), (4913, 17962), (4939, 18931), (5038, 19487), (5060, 20100)],
            61,
            5,
        ),
        # The separate Transbay approach starts beneath the upper deck,
        # then rises to the southwest end of the Salesforce Park bridge.
        Deck(
            [
                (5040, 20205),
                (5390, 20310),
                (5770, 20370),
                (6480, 20382),
                (6970, 20387),
                (7450, 20362),
                (7710, 20360),
                (7750, 20360),
            ],
            [34, 36, 38, 40, 47, 58, 60, 60],
            2,
            bus=True,
        ),
    ]
    upper = [
        # Westbound 4th Street ramps.
        Deck(
            [
                (5060, 18530),
                (5064, 18120),
                (5070, 17070),
                (5098, 16840),
                (5180, 16670),
                (5622, 16375),
            ],
            32,
            2,
            mark=(625, 770),
        ),
        Deck(
            [(5587, 17537), (5420, 17390), (5320, 17106), (5280, 16875), (5214, 15913)],
            33,
            2,
            ends=("start",),
            mark=(0, 1450),
        ),
        # Fremont exit and shared viaduct across the eastbound approaches.
        Deck(
            [
                (4908, 21157),
                (5064, 20876),
                (5301, 20639),
                (5560, 20515),
                (5909, 20456),
                (6680, 20456),
                (6930, 20473),
                (7113, 20526),
                (7270, 20667),
                (7326, 20820),
                (7326, 21200),
                (7328, 21517),
                (7357, 21590),
            ],
            [33, 36, 42, 44, 46, 46, 43, 37, 35, 34, 33, 33, 32],
            2,
            ends=("end",),
            mark=(320, 0),
        ),
        # Bay Bridge upper deck. Its rails continue inside bay_bridge.py.
        Deck(
            [
                (5214, 15913),
                (5207, 16993),
                (5150, 17715),
                (5074, 18447),
                (5056, 19100),
                (5060, 19700),
                (5060, 20180),
                (5045, 20470),
                (5006, 20716),
                (4908, 21157),
                (4852, 21360),
                (axis(21577), 21577),
                # Hold the lanes centered between the Bay Bridge trusses
                # through the change in bearing at the concrete pier.
                *(
                    (axis(y), y)
                    for y in (21760, 21880, 22500, 23100, 23284, 23500, 24580, 25350)
                ),
            ],
            61,
            5,
        ),
    ]
    return lower, upper


def draw(x, y, image, water, scale):
    """Extruded decks and shadows on the ground layer, behind building silhouettes."""
    origin = np.array([x, y])
    limit = origin + np.array(water.shape[::-1]) / scale
    if limit[0] < 4150 or origin[0] > 8000 or limit[1] < 15700:
        return

    def pixels(p):
        return np.rint((p - origin) * scale).astype("i")

    def stroke(p, color, width):
        cv2.polylines(image, [pixels(p)], False, color, max(1, round(scale * width)))

    for level, layer in enumerate(approaches()):
        nearby = [r for r in layer if (r.lo < limit).all() and (r.hi > origin).all()]
        if not nearby:
            continue
        # Let ramp surfaces open the solid through-lane shoulder at merges.
        nearby.sort(key=lambda r: -r.lanes)
        shade = np.zeros_like(water)
        for r in nearby:
            shift = np.array([19, 38] if level else [12, 24]) * r.elevation[:, None]
            side = r.normal * r.width
            cv2.fillPoly(
                shade,
                [pixels(np.vstack([r.xy + side + shift, (r.xy - side + shift)[::-1]]))],
                1,
            )
        # The bridge steelwork casts its own shadow after the approach.
        shade[max(0, round((21760 - y) * scale)) :] = 0
        image[shade > 0] = image[shade > 0] * [0.58, 0.64, 0.71]

        # Draw each course across the entire level before starting the next.
        # This opens the railings along on-ramps without breaks at their noses.
        for dy, extra, color in [
            (16, 2, INK),
            (11, 1, STEEL),
            (0, 2, INK),
            (0, 0, RIM),
            (0, -4, STEEL),
            (0, -7, None),
        ]:
            for r in nearby:
                center = r.xy.copy()
                center[:, 1] += dy * r.elevation
                side = r.normal * (r.width + extra * (1.65 if r.bus else 1))
                path = pixels(np.vstack([center + side, (center - side)[::-1]]))
                cv2.fillPoly(image, [path], color or (BUS if r.bus else ROAD))
                if not dy and extra == 2:
                    cv2.fillPoly(water, [path], 0)
                if color is None and r.lanes == 5:
                    median = (1 if level else -1) * (r.width - 11)
                    stroke(r.offset(median), YELLOW, 1.8)
                    stroke(r.offset(-median), WHITE, 1.8)

        for r in nearby:
            if r.bus:
                # Match the fascia posts and road paint of salesforce.ramp.
                for point in pixels(r.offset(r.width - 7)[::-7]):
                    cv2.line(
                        image,
                        point,
                        point + [0, 16 * scale],
                        INK,
                        max(1, round(1.4 * scale)),
                    )
                stroke(r.xy, YELLOW, 2)
                for sign in (-1, 1):
                    stroke(r.offset(sign * (r.width - 20)), WHITE, 1.6)
            else:
                for end in r.ends:
                    at = 5 if end == "start" else -6
                    edge = r.normal[at] * (r.width[at] - 9)
                    stroke([r.xy[at] - edge, r.xy[at] + edge], WHITE, 3)
                for lane in range(1, r.lanes):
                    path = r.offset((2 * lane / r.lanes - 1) * (r.width - 11))[r.mark]
                    segments = pixels(path[: (len(path) // 14) * 14]).reshape(-1, 14, 2)
                    cv2.polylines(
                        image,
                        list(segments[:, :6]),
                        False,
                        WHITE,
                        max(1, round(1.6 * scale)),
                    )


@lru_cache(maxsize=1)
def _tree_clearance():
    decks = [r for layer in approaches() for r in layer]
    return cKDTree(np.vstack([r.xy for r in decks]) / FLAT), np.vstack(
        [r.width for r in decks]
    )[:, 0]


def on_deck(x, y):
    """Keep trees below the elevated approaches rather than on the lanes."""
    if not (4300 < x < 7900 and 15800 < y < 21760):
        return False
    centers, widths = _tree_clearance()
    # Foliage centers sit roughly 1.65 crown radii above each trunk.
    point = np.array([x, y - 24]) / FLAT
    nearby = centers.query_ball_point(point, widths.max() + 31)
    if not nearby:
        return False
    return bool(
        np.any(
            np.linalg.norm(centers.data[nearby] - point, axis=1) < widths[nearby] + 31
        )
    )


def prepare(view):
    """Drop the low LiDAR viaduct contour interpreted as a roof across the busway."""
    if not (
        view.x < 5680
        and view.x + view.w / view.s > 5000
        and view.y < 20850
        and view.y + view.h / view.s > 19900
    ):
        return

    from lidar import A, B

    def viaduct(row):
        _, z, rings = row
        if not 8 < z < 9:
            return False
        points = np.array(rings[0]) @ A.T + B
        x, y = points.mean(axis=0)
        return 5200 < x < 5230 and 20290 < y < 20320 and np.ptp(points[:, 1]) > 750

    view.data["solids"] = [r for r in view.data["solids"] if not viaduct(r)]

    # Remove the roof equipment assigned to that contour, too.
    def fitting(row):
        base, _, corners = row
        if base != 8.5:
            return False
        x, y = (np.asarray(corners) @ A.T + B).mean(axis=0)
        return 5075 < x < 5576 and 19989 < y < 20777

    view.data["equipment"] = [r for r in view.data["equipment"] if not fitting(r)]
