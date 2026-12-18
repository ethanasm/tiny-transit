"""Draw original regional bus art at the same 45° camera as draw_vehicles.py.

Run python3 art/regional_bus_sprites.py to regenerate all six SVGs.
The front points down and the side profile faces right. No route information
is painted on the glass so the same sprite can represent different trips.
"""

from pathlib import Path

OUT = "#202630"
GLASS = "url(#glass)"
BLACK = "#141c26"
GREEN = "#165c43"
ORANGE = "#e85923"
GOLD = "#ffc04b"
BLUE = "#114d91"
RED = "#e53140"


def gradient(name, colors):
    step = 100 / (len(colors) - 1)
    stops = "".join(f'<stop offset="{i * step:g}%" stop-color="{color}"/>'
                    for i, color in enumerate(colors))
    direction = ' x2="0" y2="1"' if name == "glass" else ""
    return f'<linearGradient id="{name}"{direction}>{stops}</linearGradient>'


def rect(x, y, w, h, fill, radius=0, edge=None):
    stroke = f' stroke="{edge}" stroke-width=".9"' if edge else ""
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{radius}" fill="{fill}"{stroke}/>'


def path(d, color, width=0):
    paint = f'fill="none" stroke="{color}" stroke-width="{width}"' if width else f'fill="{color}"'
    return f'<path d="{d}" {paint}/>'


def dot(x, y, r, color):
    return f'<circle cx="{x}" cy="{y}" r="{r}" fill="{color}"/>'


def fan(x, y):
    return (f'<g transform="translate({x} {y})">' + dot(0, 0, 7, "#fafaf8")
            + dot(0, 0, 6.2, "#424e5a")
            + "".join(f'<path transform="rotate({angle})" d="M0 0Q-3-3-2-5.3L.4-5.2Q-1-3 0 0Z" fill="#95a6b2"/>'
                      for angle in range(0, 360, 60))
            + dot(0, 0, 1.6, OUT) + '</g>')


def roof(coach):
    # Reuse this entire assembly in all three views, including the vents.
    end = 198 if coach else 176
    edge = 9 if coach else 5
    parts = [f'<rect x="4" y="4" width="52" height="{end - 4}" rx="{edge}" fill="url(#roof)" stroke="{OUT}" stroke-width="1.3"/>']
    if coach:
        parts += [
            path("M5 95V13Q5 5 13 5H47Q55 5 55 13V95L50 67V14H10V67Z", GREEN),
            path("M5 104V189Q5 197 13 197H47Q55 197 55 189V104L50 125V176H10V125Z", ORANGE),
            path("M8 80V116M52 80V116", GOLD, 3),
            rect(13, 20, 36, 42, "#c0b8a5", 4),
            rect(12, 18, 36, 42, "url(#unit)", 4, "#798477"),
            fan(21, 31), fan(39, 31),
            path("M16 43H44M16 47H44M16 51H44M16 55H44", "#798477", 1.5),
            path("M12 72V170M48 72V170", "#c7c0ad", .85),
            rect(19, 84, 22, 16, "#ebe6d7", 3, "#a39c8b"),
            rect(19, 148, 22, 16, "#ebe6d7", 3, "#a39c8b"),
            path("M22 87H38M22 151H38", "#fffdfa", 1.5),
            path("M5 147V140L55 116V123Z", GOLD),
            path("M5 140V131L55 107V116Z", GREEN),
            path("M8 185H52", GOLD, 3),
        ]
    else:
        parts += [
            path("M5 66V10Q5 5 10 5H50Q55 5 55 10V66L49 44V14H11V44Z", BLUE),
            path("M5 136L55 112V118L5 142Z", RED),
            path("M5 165V150Q18 126 55 122V170Q55 175 50 175H10Q5 175 5 165Z", BLUE),
            path("M5 154Q22 130 55 128V132Q24 133 5 158Z", "#fff"),
            rect(12, 14, 36, 25, "url(#unit)", 3, "#677686"),
            fan(21, 26), fan(39, 26),
            rect(15, 52, 32, 64, "#abb6bf", 5),
            rect(14, 50, 32, 64, "url(#unit)", 5, "#788798"),
            rect(17, 56, 26, 31, "#627687", 2),
            path("".join(f"M19 {y}H41" for y in range(59, 86, 4)), "#b4c3cf", 1.6),
            rect(18, 93, 24, 15, "#ebeff2", 2, "#8695a2"),
            rect(21, 146, 18, 13, "#e3ebf2", 2, "#a2b6c5"),
        ]
    return "".join(parts)


def face(coach, rear):
    h = 50 if coach else 43
    accent = ORANGE if coach else BLUE
    body = "#f4ebd7" if coach else "#e9f0f4"
    cap = GREEN if coach and rear else accent
    parts = [
        rect(4, -9, 52, 10, cap, 0, OUT),
        f'<path d="M4 0H56V{h-7}Q56 {h} 49 {h}H11Q4 {h} 4 {h-7}Z" fill="{body}" stroke="{OUT}" stroke-width="1.3"/>',
        rect(4.7, .4, 50.6, 9, cap, 1),
        rect(6, h-4.7, 48, 5, OUT, 1.5),
    ]
    for x in (9, 26, 30, 34, 51):
        parts.append(rect(x-1.2, -3.5, 2.4, 1.6, "#ff5941" if rear else "#ffb642", .6))
    if rear:
        parts += [
            rect(8, 5, 44, h-26, BLACK, 3),
            rect(20, 7, 20, 6, "#262113", 1),
            path("".join(f"M11 {y}H49" for y in range(16, h-23, 3)), "#526270", 1.2),
            rect(5, h-18, 50, 10, GREEN if coach else BLUE),
            path(f"M5 {h-17}H55", GOLD if coach else RED, 2.5),
            rect(21, h-13, 18, 6, OUT, 1),
            rect(25, h-12, 10, 4, "#ececdf", .6),
        ]
        for x in (9, 51):
            parts += [rect(x-3, h-22, 6, 16, BLACK, 2), dot(x, h-19, 1.9, "#ff373f"),
                      dot(x, h-14, 1.9, "#fbb34b"), dot(x, h-9, 1.9, "#ff373f")]
    else:
        parts += [
            rect(5.5, 2, 49, h-15, BLACK, 4 if coach else 2),
            rect(13, 3.5, 34, 5, "#282014", 1),
            rect(7, 10, 46, h-25, GLASS, 4 if coach else 2),
            path(f"M30 10V{h-15}", BLACK, 1.5),
            path(f"M11 11H20L11 {h-16}H8V15Z", "#94afc2"),
            path(f"M14 {h-15}L25 18M35 {h-15}L47 18", BLACK, 1.2),
            rect(.7, 7, 4.4, 9, OUT, 1.5), rect(54.9, 7, 4.4, 9, OUT, 1.5),
        ]
        if coach:
            parts += [
                path("M5 32L30 39L55 32V43L30 46L5 43Z", GREEN),
                path("M5 31L30 38L55 31", GOLD, 2.4),
                path("M5 29L30 36L55 29", ORANGE, 2),
            ]
            for x in (10, 50):
                parts += [rect(x-3, 34, 6, 11, BLACK, 2), dot(x, 37, 2, "#fffde3"),
                          dot(x, 42, 1.6, "#fffffa")]
        else:
            parts += [
                path("M5 28H55V37H5Z", BLUE), path("M5 29H55", RED, 2.2),
                rect(7, 31, 10, 4, "#fffff2", 1), rect(43, 31, 10, 4, "#fffff2", 1),
                rect(19, 30, 22, 10, "none", 1, OUT),
                path("M25 30V40M35 30V40", OUT, 1.3),
            ]
    return "".join(parts)


def side(coach):
    w, h = (280, 89) if coach else (250, 83)
    end = w - 3
    body = "#f7eedb" if coach else "#f1f5f9"
    parts = [
        f'<path d="M3 35H{end}V{h-6}Q{end} {h} {end-6} {h}H9Q3 {h} 3 {h-6}Z" fill="{body}" stroke="{OUT}" stroke-width="1.3"/>',
        rect(6, 40, w-13, 20, BLACK, 3),
    ]
    if coach:
        parts += [
            path("M4 60H148Q173 60 198 71T276 79V88H8Q4 88 4 84Z", GREEN),
            path("M4 60H147Q173 60 199 71T276 79", GOLD, 4),
            path("M4 59H147Q173 59 199 70T276 78", ORANGE, 2),
            path("M4 39H276", ORANGE, 4),
            path("M108 65V88M149 65V88M190 72V88", "#0a4231", 1),
            path("M9 68H37M9 72H37M9 76H37M9 80H37", "#12382d", 1.7),
        ]
        wheel_x = (57, 82, 219)
        windows = range(8, 238, 29)
        doors = (244,)
    else:
        parts += [
            path("M4 60H58Q95 60 140 74T246 64V82H8Q4 82 4 78Z", BLUE),
            path("M4 61H58Q95 61 140 75T246 65", RED, 3.2),
            path("M4 39H246", BLUE, 4),
            path("M9 67H34M9 71H34M9 75H34", "#163960", 1.7),
        ]
        wheel_x = (58, 192)
        windows = range(8, 209, 25)
        doors = (108, 214)
    for x in windows:
        parts += [rect(x, 42, 27 if coach else 23, 16, GLASS, 1),
                  path(f"M{x+1} 43h7l-6 14h-1Z", "#829daf")]
    for x in doors:
        parts += [rect(x, 40, 21, h-42, BLACK, 1),
                  rect(x+2, 42, 7.5, h-47, GLASS, 1), rect(x+11, 42, 8, h-47, GLASS, 1)]
    parts += [path(f"M{end-3} 39V58", ORANGE if coach else BLUE, 5),
              rect(end-3, h-11, 4, 4, "#fffbdc", .7, OUT),
              rect(3, h-16, 3, 9, "#ef4640", .5, OUT)]
    for x in wheel_x:
        parts += [dot(x, h-1, 9, BLACK), dot(x, h-1, 5.5, "#a6b1bc"),
                  dot(x, h-1, 3.6, "#4e5a65"), dot(x, h-1, 1.7, "#ccd6dd")]
    return "".join(parts)


def sprite(coach, view):
    length = 194 if coach else 172
    if view == "side":
        w, h = (280, 98) if coach else (250, 92)
        # Undo the roof's along-track foreshortening and tilt across it instead.
        transform = "matrix(0 -.7 1.414 0 -2.66 42)"
        body = side(coach)
    else:
        w, h = (60, 250) if coach else (60, 222)
        rear = view == "rear"
        transform = f"rotate(180 30 {length / 2 + 4:g})" if rear else ""
        body = f'<g transform="translate(0 {length+4})">{face(coach, rear)}</g>'
    palette = ("#ccbf9f", "#fff9e7", "#fff9e7", "#ccbf9f") if coach else ("#bcc9d3", "#fff", "#fff", "#bcc9d3")
    defs = (gradient("roof", palette) + gradient("unit", ("#98a5ad", "#e1e6e7", "#98a5ad"))
            + gradient("glass", ("#7795aa", "#3e5265", "#233240")))
    top = f'<g transform="{transform}">{roof(coach)}</g>' if transform else roof(coach)
    layers = body + top if view == "side" else top + body
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">'
            f'<defs>{defs}</defs>{layers}</svg>\n')


if __name__ == "__main__":
    output = Path(__file__).resolve().parents[1] / "web/public/sprites"
    output.mkdir(exist_ok=True)
    for agency in ("gg", "sm"):
        for view in ("front", "rear", "side"):
            suffix = "" if view == "front" else "_" + view
            (output / f"{agency}{suffix}.svg").write_text(sprite(agency == "gg", view))
