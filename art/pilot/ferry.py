"""Ferry Building detail in global z0 coordinates from the USGS survey.

The terrace detector flattens the tapered campanile at its first broad return
(~56 m). The top returns reach 84 m. Retain the measured mass and model the
remaining taper, clock, arcades and long skylight in that envelope.
"""

import cv2
import numpy as np

from render import ROOF, WALL, WINDOW
from surfaces import grade

# Measured front of the shaft in the survey grid. The dial faces the water.
CX, CY = 10416, 24160
CLOCK = [CX, 23993, 35, 29, 3, 4]


def landmark(view):
    if (
        view.x > 11080
        or view.x + view.w / view.s < 9710
        or view.y > 24400
        or view.y + view.h / view.s < 23700
    ):
        return
    s = view.s

    def pt(x, y):
        return round((x - view.x) * s), round((y - view.y) * s)

    edge = (72, 88, 97)
    stone = (240, 219, 181)
    sun = (255, 241, 202)
    shade = (173, 153, 135)
    green = (63, 120, 124)
    dark = (55, 81, 93)
    # Clip roof paint and arcades to the measured low wings.
    texture = np.zeros_like(view.image)
    role = np.zeros_like(view.kind)

    def poly(coords, c, kind=WALL):
        pts = np.int32([pt(*p) for p in coords])
        cv2.fillPoly(texture, [pts], c)
        cv2.fillPoly(role, [pts], kind)
        cv2.polylines(texture, [pts], True, edge, s)

    def panel(left, right, top, bottom, c, kind=WALL):
        poly(
            [
                (x, y + 0.104 * (x - CX))
                for x, y in [(left, top), (right, top), (right, bottom), (left, bottom)]
            ],
            c,
            kind,
        )

    panel(9770, 11040, 24039, 24250, (183, 121, 97), ROOF)
    panel(9770, 11040, 24039, 24129, (225, 164, 123), ROOF)
    for x in range(9775, 11031, 15):
        panel(x, x + 1, 24060, 24248, (178, 121, 91), ROOF)
    panel(9800, 11003, 24113, 24161, shade, ROOF)
    panel(9800, 11003, 24111, 24152, sun, ROOF)
    for x in range(9810, 10990, 20):
        panel(x, x + 17, 24114, 24134, (153, 187, 187), ROOF)
        panel(x, x + 17, 24134, 24148, (103, 148, 156), ROOF)
    panel(9770, 11040, 24246, 24255, sun, ROOF)
    panel(9770, 11040, 24255, 24340, stone)
    for x in range(9786, 11024, 44):
        panel(x - 18, x + 18, 24261, 24304, shade)
        for i in range(-2, 3):
            panel(
                x + i * 6 - 2.7,
                x + i * 6 + 2.7,
                24266 + 1.7 * i * i,
                24303,
                dark if i % 2 else (82, 128, 143),
                WINDOW,
            )
        panel(x - 17, x + 17, 24284, 24286, stone)
    valid = (view.height > 4) & (view.height < 19) & (role > 0)
    view.image[valid] = grade(texture[valid])
    view.kind[valid] = role[valid]
    if view.x > CX + 80 or view.x + view.w / s < CX - 80:
        return

    # Stone sides of the clock shaft where the fitted square face recedes.
    x0, y0 = pt(CX - 56, 23845)
    x1, y1 = pt(CX + 55, 24120)
    if x1 <= 0 or y1 <= 0 or x0 >= view.w or y0 >= view.h:
        return
    sl = np.s_[max(0, y0) : y1, max(0, x0) : x1]
    stonework = (view.height[sl] > 18) & (view.height[sl] < 90)
    view.image[sl][stonework] = grade(np.uint8(shade))
    view.kind[sl][stonework] = WALL
    role.fill(0)
    # The clock's cream frame is flanked by piers and a narrow shaded return.
    panel(CX - 27, CX + 27, 23929, 24105, stone)
    poly(
        [(CX + 27, 23932), (CX + 45, 23919), (CX + 45, 24092), (CX + 27, 24108)], shade
    )
    for i in (-19, -9, 1, 11):
        panel(CX + i, CX + i + 7, 24028, 24102, dark, WINDOW)
        panel(CX + i, CX + i + 7, 23936, 23963, dark, WINDOW)
    for dy in (23929, 23963, 24020, 24100):
        panel(CX - 30, CX + 30, dy - 3, dy + 2, sun)
    for dx in (-27, 22):
        panel(CX + dx, CX + dx + 5, 23930, 24103, sun)
    poly(
        [(CX - 32, 23926), (CX + 28, 23932), (CX + 47, 23918), (CX - 12, 23911)],
        (141, 180, 169),
        ROOF,
    )
    panel(CX - 21, CX + 20, 23885, 23922, stone)
    poly(
        [(CX + 20, 23887), (CX + 34, 23877), (CX + 34, 23913), (CX + 20, 23924)], shade
    )
    for dx in (-14, -4, 6):
        panel(CX + dx, CX + dx + 7, 23894, 23918, dark, WINDOW)
    poly([(CX - 25, 23884), (CX + 23, 23889), (CX + 7, 23831)], green, ROOF)
    poly([(CX + 23, 23889), (CX + 36, 23876), (CX + 7, 23831)], dark, ROOF)
    center = pt(CX, CLOCK[1])
    for r, c in [(23, edge), (21, (181, 133, 79)), (19, dark), (17, (255, 244, 195))]:
        cv2.ellipse(texture, center, (r * s, round(0.84 * r * s)), 6, 0, 360, c, -1)
    cv2.ellipse(role, center, (23 * s, 19 * s), 6, 0, 360, WALL, -1)
    for angle in np.arange(12) * np.pi / 6:
        dx, dy = np.sin(angle), -0.84 * np.cos(angle)
        cv2.line(
            texture,
            pt(CX + dx * 14, CLOCK[1] + dy * 14),
            pt(CX + dx * 16, CLOCK[1] + dy * 16),
            dark,
            s,
        )
    for dx, dy in [(-9, -7), (11, -5)]:
        cv2.line(texture, center, pt(CX + dx, CLOCK[1] + dy), dark, 2 * s)
    rows, cols = np.where(role > 0)
    altitude = (CY + (cols / s + view.x - CX) * 0.104 - rows / s - view.y) / view.kz * s
    keep = altitude >= view.height[rows, cols] - 0.5
    y, x = rows[keep], cols[keep]
    view.height[y, x] = altitude[keep]
    view.kind[y, x] = role[y, x]
    view.image[y, x] = grade(texture[y, x])
