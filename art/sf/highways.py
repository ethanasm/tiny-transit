"""Grade-separated roadways for the north-up illustration.

Run this file with osmium installed to extract the small set of relevant
ways. Indexing and painting only use the renderer's normal dependencies.
"""

import json
from pathlib import Path

DATA = Path(__file__).resolve().parents[2] / ".local/coverage"
FREEWAYS = {"motorway", "motorway_link"}
STREETS = {"trunk", "primary", "secondary", "tertiary", "residential", "unclassified"}


def attributes(tags):
    kind = tags.get("highway", "")
    bridge = tags.get("bridge", "no") != "no"
    if tags.get("tunnel", "no") != "no" or tags.get("covered") == "yes":
        return None
    level = int(tags.get("layer", "1" if bridge else "0"))
    if kind not in FREEWAYS:
        if not bridge or kind.removesuffix("_link") not in STREETS:
            return None
        kind = "street"
    default = {"motorway": 4, "motorway_link": 1, "street": 2}[kind]
    lanes = max(1, min(6, int(tags.get("lanes", str(default)).split(";")[0])))
    return level, lanes, kind


def extract():
    import osmium

    class Roads(osmium.SimpleHandler):
        def __init__(self):
            super().__init__()
            self.rows = []

        def way(self, way):
            if "highway" not in way.tags:
                return
            attrs = attributes(way.tags)
            if attrs is None:
                return
            path = [(n.lon, n.lat) for n in way.nodes if n.location.valid()]
            if len(path) >= 2 and any(
                -122.526 < x < -122.34 and 37.698 < y < 37.84 for x, y in path
            ):
                self.rows.append([path, *attrs])

    handler = Roads()
    handler.apply_file(str(DATA / "complete.pbf"), locations=True)
    (DATA / "decks.json").write_text(json.dumps(handler.rows, separators=(",", ":")))
    print(len(handler.rows), "freeway sections and bridges")


def index_decks(index):
    import numpy as np
    from blocks_data import parts, points
    from shapely import LineString, STRtree, box

    # Dedicated illustrations cover the Bay Bridge and Golden Gate spans.
    # Clip in geographic coordinates, then project only the short approaches.
    bay = box(-122.38813, 37.78845, -122.36746, 37.8081)
    east = box(-122.35835, 37.812, -122.33, 37.825)
    gate = box(-122.485, 37.81129, -122.475, 37.83034)
    east_landfall = points([(-122.35835, 37.81535)])[0]
    gate_landfall = points([(-122.47980, 37.83034)])[0]
    west_landfall = points([(-122.36746, 37.80785)])[0]
    freeways, streets = [], []
    for coords, level, lanes, kind in json.loads((DATA / "decks.json").read_bytes()):
        line = LineString(coords)
        if kind == "motorway":
            for span in (bay, east, gate):
                if span.intersects(line):
                    line = line.difference(span)
        for segment in parts(line):
            if segment.is_empty or segment.geom_type != "LineString":
                continue
            p = points(segment.segmentize(0.00022).coords)
            if kind == "motorway":
                # Ease the individual carriageways underneath the illustrated
                # deck. Both Oakland-bound lanes and the return span bend at
                # Yerba Buena Island, unlike the straight drawn bridge axis.
                for end in (p, p[::-1]):
                    x, y = end[0] - east_landfall
                    if abs(x) < 3 and abs(y) < 140:
                        side = 1 if y > 0 else -1
                        target = east_landfall + [50 + 16 * side, 55 * side - 13]
                        weight = np.maximum(
                            0, 1 - np.linalg.norm(end - end[0], axis=1) / 420
                        )
                        end[:] = np.rint(end + weight[:, None] * (target - end[0]))
                    x, y = end[0] - gate_landfall
                    if abs(x) < 50 and abs(y) < 36:
                        end[0] += [4, 34]
                    x, y = end[0] - west_landfall
                    if abs(x) < 3 and abs(y) < 90:
                        end[0] = west_landfall + [-38, 33]
            width = 18 * lanes + (11 if kind == "motorway" else 9)
            row = p, level, width, lanes, kind
            (streets if kind == "street" else freeways).append(row)

    # DataSF already covers the surface network. Only repaint bridges
    # close to the freeway so other streets retain their surveyed curbs.
    tree = STRtree([LineString(row[0]) for row in freeways])
    for row in streets:
        if len(tree.query(LineString(row[0]), predicate="dwithin", distance=85)):
            index.add("deck", *row, margin=126)
    for row in freeways:
        index.add("deck", *row, margin=126)


def draw_decks(block, *, ground=None):
    import cv2 as cv
    import numpy as np
    from shapely import LineString
    from streets import ASPHALT, WHITE, dashed

    rows = [
        row
        for row in block.records("deck")
        if ground is None or (row[1] == 0) == ground
    ]
    if not rows:
        return
    img = block.image
    built = getattr(block, "built", np.uint8(0))

    def band(p, width, color):
        # Round joins on bends, flat ends at junctions and changes of grade.
        shape = LineString(p).buffer(width / 2, cap_style="flat", quad_segs=4)
        if not shape.is_empty:
            cv.fillPoly(
                img, [np.rint(shape.exterior.coords).astype("i")], color, cv.LINE_AA
            )

    for layer in sorted({row[1] for row in rows}):
        group = [
            (p, z, w + (6 if k == "street" else 0), n, k)
            for p, z, w, n, k in rows
            if z == layer
        ]
        # Paint each grade as a unit so contiguous ramps and lanes merge
        # before striping. Only elevated sections cast a viaduct shadow.
        if layer > 0:
            for p, _, w, *_ in group:
                d = np.gradient(p.astype(float), axis=0)
                normals = np.column_stack((-d[:, 1], d[:, 0]))
                normals /= np.maximum(1, np.linalg.norm(normals, axis=1))[:, None]
                depth = normals @ [7, 12]
                far = normals * (np.sign(depth) * (w / 2 + 5) + depth)[:, None]
                for a, b, u, v in zip(p, p[1:], far, far[1:]):
                    quad = np.rint([a, a + u, b + v, b]).astype("i")
                    cv.fillConvexPoly(img, quad, (87, 96, 101), cv.LINE_AA)
        for color, extra in [((70, 86, 96), 9), ((179, 188, 186), 5), (WHITE, 2)]:
            for p, _, w, *_ in group:
                band(p, w + extra, color)
        for p, _, w, _, kind in group:
            if kind == "street":
                # Carry the pavement across the last anti-aliased kerb edge.
                p = p.copy()
                for end in (p, p[::-1]):
                    d = end[0] - end[1]
                    end[0] += np.rint(3 * d / max(1, np.linalg.norm(d))).astype("i")
            band(p, w, ASPHALT if kind == "street" else (109, 121, 134))
        for p, _, w, lanes, kind in group:
            for i in range(1, lanes):
                dashed(img, p, WHITE, 1, 34, 12, w * (i / lanes - 0.5))
            if kind == "motorway":
                dashed(img, p, (250, 202, 106), 2, 24, 24, 4 - w / 2)

        if layer == 0:
            # At the foot of a ramp the cross street runs through the
            # junction. Clear the overlapping lane lines on the divided arms.
            junction = np.zeros(img.shape[:2], np.uint8)
            for p, _, _, _, kind in group:
                if kind == "motorway_link":
                    for pt in (p[0], p[-1]):
                        cv.circle(junction, tuple(pt), 70, 255, -1)
            if junction.any():
                mask = np.zeros_like(junction)
                for p, w, *_ in block.records("road"):
                    cv.polylines(mask, [p], False, 255, w)
                # A building in front of the junction stays in front.
                img[(mask & junction & ~built) != 0] = ASPHALT


if __name__ == "__main__":
    extract()
