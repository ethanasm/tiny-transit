"""Hand-drawn civic landmarks registered to the municipal street grid.

Block corners and roof heights come from the DataSF / USGS scene. Layout
reference: NOAA's 2025 San Francisco mosaic (InPort 75476, tiles
552000e4185000n and 549000e4182000n). No photographic pixels are used.
"""

from functools import lru_cache

import cv2
import numpy as np

from blocks import SCALE as S
from lidar import K
from render import ROOF

PLAZA = 5  # Already planted. Do not add a second canopy from the aerial survey.

CREAM = (255, 246, 219)
INK = (60, 74, 83)
STONE = (222, 211, 192)
GOLD = (226, 165, 54)
SCARLET = (195, 70, 54)


def canvas(w, h):
    return np.zeros((h * S, w * S, 3), "uint8")


def ground_plan(w, h):
    """Paving joints aligned with the local block, rather than the map."""
    from salesforce import line

    img = canvas(w, h)
    img[:] = (232, 214, 184)
    for u in range(4, w, 13):
        line(img, [(u, 0), (u, h)], (217, 197, 173), 0.5)
    for v in range(4, h, 13):
        line(img, [(0, v), (w, v)], (217, 197, 173), 0.5)
    return img


def project(img):
    # Local u runs east, v runs north. Return a projector for the feet of
    # vertical objects, which must stay upright on the oblique map.
    h, w = np.array(img.shape[:2]) // S
    matrix = np.array([[-1, 1, w * S], [0.99, 0.508, 0]])
    pixels = cv2.warpAffine(img, matrix, ((w + h) * S, round((w + h * 0.52) * S)))

    def at(u, v):
        return w - u + v, u * 0.99 + v * 0.508

    return pixels, at


def lawn(img, u, v, w, h, r=3):
    from salesforce import box, line

    box(img, u - 2, v - 2, w + 4, h + 4, CREAM, r)
    box(img, u, v, w, h, (73, 112, 69), r)
    box(img, u + 2, v + 2, w - 3, h - 3, (135, 176, 84), r)
    box(img, u + 5, v + 5, w - 10, h - 10, (168, 195, 100), r)
    if r >= 10:
        return
    rng = np.random.default_rng(u * 701 + v)
    for a, b in rng.uniform((u + 8, v + 8), (u + w - 8, v + h - 8), (w * h // 250, 2)):
        line(img, [(a, b), (a + 2, b + 2)], (152, 180, 89))


def visitors(img, at, rng, paths):
    from salesforce import line, oval

    for u, v, w, h, n in paths:
        for a, b in rng.random((n, 2)):
            x, y = at(u + a * w, v + b * h)
            oval(img, x + 3, y + 1, 4, 1.9, (158, 143, 119))
            line(img, [(x, y), (x, y - 5)], INK, 2.5)
            oval(
                img,
                x,
                y - 4,
                2.6,
                2.6,
                [SCARLET, CREAM, GOLD, (33, 99, 140)][int(a * 4)],
            )
            oval(img, x, y - 7, 1.8, 1.8, (87, 64, 55))


def palms(img, x, y, rng):
    from salesforce import line

    line(img, [(x + 19, y + 11), (x, y), (x, y - 47)], (107, 82, 60), 6)
    line(img, [(x - 1, y), (x - 1, y - 47)], (203, 156, 91), 2)
    for i in range(16):
        a = 2.4 * i
        r = rng.uniform(21, 30)
        dx, dy = np.cos(a) * r, np.sin(a) * r * 0.7
        arc = [(x, y - 47), (x + dx * 0.6, y - 54 + dy * 0.6), (x + dx, y - 46 + dy)]
        line(img, arc, (41, 92, 76), 6)
        line(img, arc, [(109, 155, 61), (69, 141, 89)][i % 2], 3.7)
        line(img, arc[:2], (187, 199, 92), 1)


def parasol(img, x, y, r, color):
    from salesforce import line, oval

    oval(img, x + 4, y + 4, r + 1, r * 0.73, (119, 112, 110))
    oval(img, x, y, r + 1, r * 0.73 + 1, INK)
    oval(img, x, y, r, r * 0.73, color)
    for a in np.arange(8) * np.pi / 4:
        line(
            img,
            [(x, y - 2), (x + r * np.cos(a), y + r * 0.73 * np.sin(a))],
            CREAM,
            0.85,
        )
    oval(img, x, y - 2, 1.5, 1.5, CREAM)


@lru_cache
def union():
    from salesforce import box, line, oval, tree

    rng = np.random.default_rng(1903)
    plan = ground_plan(446, 409)
    # Terraces, broad granite bands and the central apron of the Dewey Monument.
    box(plan, 85, 82, 275, 244, (121, 125, 132), 4)
    box(plan, 87, 84, 271, 237, (177, 171, 160), 4)
    for i in range(5):
        box(plan, 89, 107 + i * 39, 267, 16, (232, 216, 186))
        box(plan, 89, 123 + i * 39, 267, 1, (255, 246, 230))
    box(plan, 172, 163, 99, 103, (236, 212, 175), 10)
    for i in range(7):
        line(plan, [(105, 80 + i * 3), (334, 80 + i * 3)], CREAM, 1)
        line(plan, [(180, 305 + i * 3), (266, 305 + i * 3)], CREAM, 1)
    # Planters flanking the steps, paired lawns along Geary and Post.
    for u in (82, 282):
        for v in (13, 341):
            lawn(plan, u, v, 79, 56)
    for u in (18, 366):
        for v in (76, 243):
            lawn(plan, u, v, 61, 79, 6)
            box(plan, u + 8, v + 4, 42, 65, INK, 4)
            box(plan, u + 8, v, 42, 64, CREAM, 4)
            for j in range(5):
                box(plan, u + 12 + j * 7, v + 4, 6, 56, (144, 181, 185))
    for u in (97, 282):
        for v in (97, 304):
            box(plan, u, v, 66, 11, (80, 102, 75), 3)
            for a, b in rng.random((65, 2)):
                oval(
                    plan,
                    u + a * 62 + 2,
                    v + b * 9,
                    1.5,
                    1.5,
                    [SCARLET, GOLD, CREAM][int(b * 3)],
                )
    img, at = project(plan)
    visitors(
        img,
        at,
        rng,
        [(91, 110, 261, 184, 47), (175, 21, 86, 360, 32), (30, 171, 373, 67, 19)],
    )
    for u in (110, 141, 169, 283, 313, 343):
        for v in (181, 211, 241):
            parasol(
                img,
                *at(u, v),
                9,
                GOLD if v == 211 and u in (141, 313) else (57, 119, 170),
            )
    for u in (54, 392):
        for v in (173, 233):
            for i in range(2):
                line(img, [at(u + 5 * i, v), at(u + 5 * i, v + 12)], (134, 95, 62), 3)
    for v in (32, 375):
        for u in (93, 115, 139, 297, 319, 341):
            tree(img, *at(u, v), rng.uniform(13, 18), rng)
    for v in (66, 345):
        for u in (45, 75, 367, 397):
            palms(img, *at(u, v), rng)
    # Three globe lamps punctuate the open terrace on the Geary side.
    for u in (167, 248, 267):
        x, y = at(u, 34)
        oval(img, x + 5, y + 4, 8, 4, (168, 139, 111))
        line(img, [(x, y), (x, y - 16)], INK, 2)
        oval(img, x, y - 17, 3, 3, CREAM)
    # A granite column with its patinated victory figure. Retain its height
    # separately from the paving, without inflating any of the ground shadows.
    x, y = at(219, 211)
    line(img, [(x, y), (x + 84, y + 42)], (148, 133, 116), 10)
    base = img.copy()
    for dy, r, col in [
        (0, 27, INK),
        (-2, 26, CREAM),
        (-3, 20, (170, 152, 135)),
        (-6, 18, CREAM),
        (-9, 13, INK),
        (-12, 13, STONE),
    ]:
        oval(img, x, y + dy, r, r * 0.7, col)
    for dx, r, col in [(0, 8, INK), (0, 6, (176, 170, 155)), (-2, 3, CREAM)]:
        line(img, [(x + dx, y - 15), (x + dx, y - 88)], col, r * 2)
    for dy, r, col in [
        (-82, 9, GOLD),
        (-85, 11, INK),
        (-87, 11, CREAM),
        (-90, 8, GOLD),
    ]:
        oval(img, x, y + dy, r, 4, col)
    line(img, [(x - 4, y - 91), (x, y - 100), (x + 3, y - 91)], INK, 3)
    line(img, [(x - 7, y - 103), (x, y - 98), (x + 9, y - 99)], (53, 110, 95), 3)
    oval(img, x, y - 103, 2.8, 3, INK)
    relief = np.clip((y - np.arange(img.shape[0]) / S) / K, 0, 28).astype("f")
    depth = np.where(cv2.absdiff(img, base).any(axis=2), relief[:, None], 0)
    return img, depth


@lru_cache
def civic():
    from salesforce import box, line, oval, tree

    rng = np.random.default_rng(1915)
    plan = ground_plan(422, 848)
    # The Fulton axis, paving stripes, symmetrically paired play gardens.
    box(plan, 0, 317, 421, 214, (169, 161, 155))
    for i in range(11):
        box(plan, 0, 318 + i * 21, 420, 2, CREAM)
    box(plan, 73, 386, 263, 76, (238, 199, 142))
    for v in (94, 562):
        lawn(plan, 18, 33 if v == 94 else 589, 100, 226)
        lawn(plan, 138, 33 if v == 94 else 755, 127, 60)
        lawn(plan, 138, v + 12, 127, 166)
        lawn(plan, 277, v + 9, 83, 182, 8)
        # Curving play decks, climbing rings, blue safety surfacing and slides.
        for x, y, r in [(321, v + 55, 27), (311, v + 106, 24), (321, v + 142, 31)]:
            for off, col in [
                (1, INK),
                (0, CREAM),
                (-3, (81, 163, 183)),
                (-10, (145, 202, 198)),
            ]:
                oval(plan, x, y, r + off, r + off, col)
            oval(plan, x, y, 10, 10, INK)
            oval(plan, x, y - 4, 9, 9, GOLD)
            line(plan, [(x, y + 1), (x - 9, y + 4), (x - 8, y + 18)], SCARLET, 5)
        box(plan, 275, 33 if v == 94 else 761, 73, 48, INK, 5)
        box(plan, 275, 29 if v == 94 else 757, 73, 48, CREAM, 5)
        for x in range(282, 342, 7):
            box(plan, x, 33 if v == 94 else 762, 5, 38, (144, 181, 185))
    img, at = project(plan)
    for v in (97, 565):
        for u, t in [(321, 55), (311, 106), (321, 142)]:
            x, y = at(u, v + t)
            oval(img, x, y - 10, 10, 7, INK)
            oval(img, x, y - 12, 9, 6, GOLD)
            for dx in (-8, 8):
                line(img, [(x + dx, y), (x + dx, y - 12)], INK, 2)
            line(
                img,
                [(x, y - 13), (x + 10, y - 11), (x + 17, y), (x + 23, y + 2)],
                SCARLET,
                5,
            )
            line(
                img,
                [(x, y - 14), (x + 10, y - 12), (x + 17, y - 1), (x + 23, y + 1)],
                GOLD,
                2,
            )
    visitors(
        img,
        at,
        rng,
        [(6, 396, 386, 56, 42), (122, 20, 10, 797, 22), (365, 65, 15, 716, 34)],
    )
    for v in (339, 369, 492, 517):
        for u in range(64, 339, 25):
            x, y = at(u, v)
            oval(img, x + 5, y, 14, 7, (121, 126, 118))
            line(img, [(x, y), (x, y - 15)], (96, 77, 56), 3)
            tree(img, x, y - 17, rng.uniform(10, 13), rng)
    # Globe lamps along the pedestrian axis.
    for v in (303, 547):
        for u in range(32, 258, 37):
            x, y = at(u, v)
            line(img, [(x, y), (x, y - 17)], INK, 2)
            oval(img, x, y - 17, 3.5, 3.5, INK)
            oval(img, x, y - 18, 3, 3, CREAM)
    for v in (105, 573):
        for i in range(9):
            tree(img, *at(282, v + 20 * i), 9, rng)
    for v in (46, 786):
        for u in (41, 75, 155, 237, 379):
            tree(img, *at(u, v), rng.uniform(12, 16), rng)
    for u in (355, 379):
        for v in (401, 425, 449):
            parasol(img, *at(u, v), 10, SCARLET)
    return img, 0


@lru_cache
def city_hall():
    """Replace the survey's octagonal steps with the ribbed dome and lantern."""
    from salesforce import line, oval

    img = canvas(280, 415)
    depth = np.zeros(img.shape[:2], "f")
    cx, cy = 140, 411

    def ring(h, r, color):
        y = cy - h * K
        oval(img, cx, y, r, r * 0.704, color)
        cv2.ellipse(
            depth,
            (cx * S, round(y * S)),
            (round(r * S), round(0.704 * r * S)),
            0,
            0,
            360,
            h,
            -1,
        )

    def drum(base, top, r, count, hue):
        # Build the cylinder as stacked horizontal slices, with curved cornices.
        for h in np.arange(base, top, 0.24):
            ring(h, r, hue)
        for i in range(count):
            a = (i + 0.5) * np.pi / count
            x, y = cx + r * np.cos(a), cy + 0.704 * r * np.sin(a)
            w = r * np.pi / count * np.sin(a)
            if w < 2:
                continue
            seg = [(x, y - K * base - 5), (x, y - K * top + 4)]
            line(img, seg, INK, w * 0.61)
            line(img, seg, (90, 127, 142), w * 0.39)
            for dh in (6, 12):
                v = y - K * base - dh
                line(img, [(x - w * 0.27, v), (x + w * 0.27, v)], STONE, 1.4)
            line(img, seg, STONE, 1.4)
            for dx in (-0.43, 0.43):
                column = np.array(seg) + [w * dx, 2]
                line(img, column, (130, 119, 107), w * 0.21)
                line(img, column - 1, CREAM, w * 0.17)
            oval(img, x, y - K * top + 6, w * 0.15, 2, GOLD)
        for dh, dr, color in [
            (0, 2, INK),
            (0.7, 3, STONE),
            (1.3, 4, CREAM),
            (1.8, 1, GOLD),
            (2.2, 0, (162, 155, 140)),
        ]:
            ring(top + dh, r + dr, color)

    drum(25.7, 36, 115, 15, (185, 169, 144))
    drum(38, 52, 114, 12, STONE)
    drum(54, 59, 94, 18, (169, 160, 140))

    # The rotunda's silver-grey shell is an ellipsoid viewed obliquely.
    # Solve its visible surface in screen space. Keep the upper root, which
    # preserves the actual height of each rib over the drum.
    row, col = np.ogrid[: img.shape[0], : img.shape[1]]
    x = ((col / S - cx) / 94).astype("f")
    y = (cy - row / S - 60 * K).astype("f")
    rise, radius = 24 * K, 94 * 0.704
    k = rise**2 + radius**2
    root = k * (1 - x**2) - y**2
    z = (rise * y + radius * np.sqrt(np.maximum(root, 0))) / k
    south = (rise * z - y) / radius
    visible = (root >= 0) & (z >= 0)
    light = 50 * z - 43 * x - 24 * south
    phase = (np.arctan2(south, x) * 12 / np.pi) % 1
    light += 11 * np.cos(phase * np.pi)
    shell = np.clip(np.array([135, 151, 156]) + light[..., None], 0, 255).astype(
        "uint8"
    )
    shell[phase < 0.085] = (92, 101, 103)
    shell[phase > 0.90] = (235, 222, 182)
    shell[(phase > 0.95) & (z > 0.35)] = GOLD
    img[visible] = shell[visible]
    depth[visible] = (60 + z * 24)[visible]
    for a in np.arange(0.5, 12) * np.pi / 12:
        u, v = cx + 83 * np.cos(a), cy - 71 * K + 58 * np.sin(a)
        for r, color in [(6, INK), (5, CREAM), (3, GOLD), (2, INK)]:
            oval(img, u, v, r * 0.8, r, color)
    drum(82.5, 87, 15, 5, STONE)
    for h in np.arange(89, 92, 0.25):
        ring(h, 13 * np.sqrt(1 - ((h - 89) / 3) ** 2), (113, 133, 135))
    for h in np.arange(91.8, 93.75, 0.15):
        ring(h, 2, GOLD)
    ring(93.75, 3, GOLD)
    return img, depth


@lru_cache
def hall_roof():
    """The two roof wings, each wrapped in skylights around a light court."""
    from salesforce import box

    img = canvas(272, 598)
    for u in (8, 242):
        box(img, u, 5, 22, 588, INK)
        box(img, u + 1, 7, 20, 584, CREAM)
        for v in range(9, 585, 6):
            box(img, u + 3, v, 16, 5, (149, 182, 186))
    for v in (5, 571):
        box(img, 28, v, 216, 21, INK)
        box(img, 28, v + 1, 216, 19, CREAM)
        for u in range(29, 241, 6):
            box(img, u, v + 3, 5, 15, (152, 187, 193))
    for v in (35, 530):
        box(img, 50, v, 175, 32, CREAM)
        for u in range(53, 218, 10):
            for j in range(4):
                box(img, u, v + 3 + j * 7, 9, 6, (81, 110, 134))
    # The central light-coloured pediments cross the darker perimeter.
    for u in (0, 187):
        box(img, u, 230, 85, 128, (120, 127, 128))
        box(img, u, 233, 85, 121, (216, 204, 185))
        box(img, u, 259, 85, 49, CREAM)
        for a in range(0, 81, 6):
            box(img, u + a, 262, 1, 43, STONE)
    return project(img)[0]


@lru_cache
def yerba():
    from salesforce import box, line, oval, tree

    rng = np.random.default_rng(1993)
    img = ground_plan(755, 527)
    # The esplanade, amphitheatre and two arcs of the waterfall terrace.
    lawn(img, 203, 38, 526, 403, 114)
    oval(img, 455, 232, 219, 162, (175, 203, 105))
    for i in range(94):
        dx, dy = rng.uniform(-185, 185), rng.uniform(-137, 137)
        if (dx / 185) ** 2 + (dy / 137) ** 2 < 1:
            line(img, [(455 + dx, 232 + dy), (459 + dx, 231 + dy)], (152, 184, 90))
    for r, color in [(95, (103, 131, 78)), (92, CREAM), (82, (144, 180, 90))]:
        oval(img, 389, 355, r, r * 0.75, color)
    for r, color in [(40, INK), (38, CREAM), (33, (166, 189, 182)), (29, CREAM)]:
        oval(img, 389, 375, r, r * 0.69, color)
    for a in np.arange(0, 2 * np.pi, np.pi / 6):
        line(
            img,
            [(389, 375), (389 + 32 * np.cos(a), 375 + 22 * np.sin(a))],
            (129, 158, 153),
            2,
        )
    oval(img, 389, 375, 10, 7, CREAM)
    # Curved stone paths lead from the esplanade to Mission Street.
    t = np.linspace(-0.72, 2.5, 86)
    perimeter = np.column_stack([450 + 245 * np.cos(t), 238 + 211 * np.sin(t)])
    line(img, perimeter, (111, 147, 92), 20)
    line(img, perimeter, CREAM, 16)
    line(img, perimeter, STONE, 11)
    for x in range(50, 195, 23):
        for y in range(30, 466, 23):
            box(img, x, y, 21, 21, (210, 193, 174))
            box(img, x + 2, y + 2, 17, 17, CREAM)
    v = np.arange(-155, 156)
    path = np.column_stack((77 + 0.0016 * v**2, v + 275))
    line(img, path + [8, 16], (143, 135, 130), 53)
    line(img, path + [3, 5], INK, 55)
    line(img, path, INK, 52)
    line(img, path, CREAM, 49)
    line(img, path, (73, 134, 157), 41)
    line(img, path - [5, 0], (134, 197, 202), 24)
    for j in range(10, 309, 5):
        line(img, [path[j] - [18, 0], path[j] + [4, 1]], (222, 243, 224), 1.4)
    for x in (139, 161):
        lawn(img, x, 52, 18, 155)
        lawn(img, x, 295, 18, 138)
    line(img, [(196, 75), (197, 339), (262, 433), (355, 450), (735, 450)], CREAM, 18)
    visitors(
        img,
        lambda u, v: (u, v),
        rng,
        [(188, 121, 16, 188, 9), (20, 460, 685, 15, 21), (301, 167, 264, 130, 18)],
    )
    for x, y, n in [
        (225, 111, 9),
        (405, 88, 10),
        (252, 393, 5),
        (467, 395, 10),
        (560, 157, 7),
        (697, 424, 2),
        (680, 349, 3),
    ]:
        for i in range(n):
            tree(img, x + i * 21, y + rng.uniform(-22, 22), rng.uniform(15, 26), rng)
    return img, 0


def landmarks(view):
    from salesforce import paste

    def visible(x, y, width, height):
        return (
            x < view.x + view.w / S
            and x + width > view.x
            and y < view.y + view.h / S
            and y + height > view.y
        )

    if visible(11853, 11380, 870, 585):
        roof = hall_roof()
        paste(view, roof, roof[:, :, 1], 11853, 11380, np.float32(25.7))
    if visible(12150, 11360, 280, 415):
        img, z = city_hall()
        paste(view, img, z, 12150, 11360, z, ROOF)

    # Each image is generated lazily, once per process. Test padded bounds so
    # an edge falling across two tiles gets the same ink and shadow on both.
    for draw, x, y, w, h in [
        (yerba, 8300, 17870, 755, 527),
        (union, 11614, 17525, 855, 659),
        (civic, 11136, 11860, 1270, 863),
    ]:
        if visible(x, y, w, h):
            img, z = draw()
            paste(view, img, img[:, :, 1], x, y, z, PLAZA)
