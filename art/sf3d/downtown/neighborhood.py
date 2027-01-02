"""Bind only approved, byte-identical finishes from the city package to survey geometry."""

import hashlib
import importlib
import sys
from collections import Counter
from zipfile import ZipFile

BLOCKS = "207a1042f5a2d96925286cac24941d2faecef54919ead186b6a47a96d01f151d"
APPROVED = "172ee25d053f0b75c836fab3a14762a028f5e919079be46adc885ef029c8af3c"
RULES = {
    "assign_materials.py": "d5d16eeae36855cb6cddb89c18b91e480188830a55aaddbe957a8e27a29ffa55",
    "catalog_blocks_v1.py": "c8d6fa8abcf00850b8f18a00634cc1a251308252bdf2b51aea32a5ae6e114e00",
}
WALLS = ("brick-warehouse", "industrial-loft")
ROOFS = ("roof-dark-bur", "roof-pale-membrane")
FILES = (*WALLS, *(w + "-windows" for w in WALLS), *ROOFS)


def verify(path, expected):
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(f"City source drift in {path.name}")
    return path


def bind(brain, survey, blocks, write):
    from shapely import STRtree
    from shapely.geometry import Polygon

    art = brain / "projects/tiny-transit/art-direction/city-production/blocks-v1"
    for name, sha in RULES.items():
        verify(art / name, sha)
    sys.path.insert(0, str(art))
    rules = importlib.import_module("assign_materials")
    archives = brain / "attachments"
    with (
        ZipFile(verify(archives / "tt-city-blocks-v1-package.zip", BLOCKS)) as city,
        ZipFile(verify(archives / "tt-neighborhood-art-v1.zip", APPROVED)) as prior,
    ):
        for name in FILES:
            kind = name.removesuffix("-windows")
            suffix = "-windows" if name != kind else ""
            data = city.read(f"textures/tt-city-blocks-v1-sf-{kind}-v1{suffix}.png")
            if data != prior.read(
                f"tt-neighborhood-art-v1/assets/tt-mat-{name}-v1.png"
            ):
                raise ValueError(f"Unapproved texture {name}")
            write(f"data/neighborhood/{name}.png", data)

    # The pilot's consolidated solids and the assignment engine's tier indices
    # are distinct. Require a unique spatial match instead of joining IDs.
    src = survey["scene"]
    shapes = [Polygon(r[0], r[1:]).buffer(0) for _, _, r in src["solids"]]
    index = STRtree(shapes)
    counts = Counter()
    assignments = {}
    for block in blocks:
        rings = block["rings"]
        p = Polygon(rings[0], rings[1:]).buffer(0)
        matches = []
        for i in index.query(p):
            q = shapes[i]
            if not 0.90 * p.area <= q.area <= p.area / 0.90:
                continue
            common = p.intersection(q).area
            iou = common / (p.area + q.area - common)
            if iou >= 0.90:
                matches.append((int(i), iou))
        if len(matches) != 1:
            continue
        i, score = matches[0]
        record = rules.assign_building_material(
            i, src["solids"], src["looks"], src["wall"], src["tower"]
        )
        wall = record["facadeId"].removeprefix("sf-").removesuffix("-v1")
        roof = record["roofId"].removeprefix("sf-").removesuffix("-v1")
        if wall in (*WALLS, "stone", "glass"):
            block["wall"] = wall
            counts[wall] += 1
        if roof in ROOFS:
            block["roof"] = roof
            counts[roof] += 1
        if "wall" in block or "roof" in block:
            assignments[block["id"]] = [
                i,
                round(score, 5),
                record["ruleId"],
                record["fallbackUsed"],
            ]
    return {
        "blocksSHA256": BLOCKS,
        "approvedSHA256": APPROVED,
        "rules": RULES,
        "counts": dict(counts),
        "key": ["sceneSolidIndex", "footprintIoU", "rule", "districtFallback"],
        "assignments": assignments,
    }
