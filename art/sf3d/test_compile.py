import json
import math
import statistics
import subprocess
import tempfile
import unittest
from pathlib import Path

from pyproj import Geod
from shapely import STRtree, LineString, Point, Polygon, union_all

from compile import BOUNDS, HERE, LANDMARKS, LAT, LON, ROOT, SOURCES, digest, geographic, local, read


def check_errors(errors, limit):
    ordered = sorted(errors)
    print(f"n={len(errors)} median={statistics.median(errors):.3f} "
          f"p95={ordered[math.ceil(.95*len(errors))-1]:.3f} max={max(errors):.3f} "
          f"outliers={sum(e > limit for e in errors)} m")
    return max(errors) <= limit


class Slice(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = json.loads((HERE / "data/scene.json").read_text())
        cls.blocks = json.loads((HERE / "data/blocks.json").read_text())
        cls.routes = {r["id"]: r["points"] for r in cls.data["routes"]}

    def test_frame(self):
        self.assertEqual(local(LAT, LON), (0, 0))
        for p in [(0, 10), (-12, 0), (-240, -520), (2100, 1700)]:
            self.assertLess(math.dist(local(*geographic(*p)), p), .001)
        self.assertGreater(geographic(0, 20)[0], LAT)
        self.assertLess(geographic(-10, 0)[1], LON)
        self.assertGreater(max(p[2] for p in self.data["terrain"]["vertices"]), 20)

    def test_agency_geodesics(self):
        # Hold the agency coordinates fixed. Compute east and north by the
        # inverse ellipsoidal geodesic, independent of both scale constants.
        geod = Geod(ellps="WGS84")
        static = read("shared/data/static.json")
        stops = {s["id"]: s for p in static["places"] for s in p["stops"]}
        errors = []
        for stop in self.data["stops"]:
            s = stops[stop["id"]]
            azimuth, _, length = geod.inv(-122.416318, 37.777502, s["lon"], s["lat"])
            angle = math.radians(azimuth)
            target = length * math.sin(angle), length * math.cos(angle)
            errors.append(math.dist(target, stop["at"][:2]))
        self.assertTrue(check_errors(errors, 12))

    def test_municipal_controls(self):
        # Fixed DataSF intersections independent of the GTFS shapes.
        market = [(1897.91, 1876.72), (1665.99, 1647.44), (1510.68, 1493.91)]
        for key, controls in {
            "F-outbound": [(1975.94, 1798.53), *market],
            "14-outbound": [(2035.72, 1738.63), (1958.44, 1661.99), (1880.96, 1585.15)],
            "N-outbound": market, "Yellow-outbound": market,
        }.items():
            pts = self.routes[key]
            line = LineString([p[:2] for p in pts])
            print(key, end=" ")
            self.assertTrue(check_errors([line.distance(Point(p)) for p in controls], 15))
            if key.startswith("F"):
                distances = [line.project(Point(p)) for p in [(2044, 1857), *controls]]
                self.assertEqual(distances, sorted(distances))
                self.assertLess(line.distance(Point(2044, 1857)), 2)
        at = Point(market[1])
        crossing = [min(self.routes[k+"-outbound"], key=lambda p: at.distance(Point(p[:2])))
                    for k in ("F", "N", "Yellow")]
        self.assertEqual([p[3] for p in crossing], ["street", "metro", "bart"])
        self.assertTrue(crossing[0][2] > crossing[1][2] > crossing[2][2])
        for direction in ["inbound", "outbound"]:
            pts = self.routes["N-"+direction]
            self.assertIn("portal", [p[3] for p in pts])
            self.assertLess(max(abs(a[2]-b[2]) for a, b in zip(pts, pts[1:])), 2)

    def test_fourth_and_market(self):
        # OSM way metadata gives an ordering, never an elevation.
        raw = (ROOT / "tools/osm/cache/tunnels.json").read_bytes()
        self.assertEqual(digest(raw), "712795054f2ef973e8a2ce896b2d0e2d16d17f33c01f5048be9c9b8459ce30d8")
        elements = json.loads(raw)["elements"]
        nodes = {p["id"]: local(p["lat"], p["lon"]) for p in elements if p["type"] == "node"}
        ways = {p["id"]: p for p in elements if p["type"] == "way"}
        control = Point(919, 911)
        heights = []
        for line, level, layer, way in [
            ("F", "street", 0, 160305461), ("N", "metro", -2, 340366203),
            ("Yellow", "bart", -3, 160308691), ("T", "central", -4, 1335815555),
        ]:
            w = ways[way]
            self.assertEqual(int(w["tags"].get("layer", 0)), layer)
            alignment = LineString([nodes[n] for n in w["nodes"]])
            pts = self.routes[line+"-outbound"]
            nearest = min(pts, key=lambda p: control.distance(Point(p[:2])))
            self.assertEqual(nearest[3], level)
            self.assertLess(control.distance(Point(nearest[:2])), 5)
            self.assertLess(alignment.distance(Point(nearest[:2])), 15)
            heights.append(nearest[2])
        self.assertTrue(all(a>b for a,b in zip(heights, heights[1:])))

    def test_survey_and_clearance(self):
        for group in [*map(self.data.get, ["roads", "routes", "stops", "landmarks"]), self.blocks]:
            self.assertEqual(len(group), len({s["id"] for s in group}))
        self.assertEqual({int(s["id"]) for s in self.data["landmarks"]}, set(LANDMARKS))
        self.assertFalse(any(int(b["id"].split("-")[0]) in LANDMARKS for b in self.blocks))
        polygons = [Polygon(b["rings"][0], b["rings"][1:]) for b in self.blocks]
        self.assertTrue(all(p.is_valid and BOUNDS.covers(p) for p in polygons))
        self.assertEqual(len(polygons), len({p.normalize().wkb for p in polygons}))
        for pts in self.routes.values():
            self.assertLess(max(math.dist(a[:2], b[:2]) for a, b in zip(pts, pts[1:])), 8.02)
            surface = [p[:2] for p in pts if p[3] == "street"]
            if surface:
                path = LineString(surface)
                self.assertFalse(any(p.intersects(path) for p in polygons))

    def test_body_clearance(self):
        # Sample the actual renderer poses, including the F chord heading.
        # Test every street segment in either direction at <=0.5 m intervals.
        script = """
          import {prepare, position} from './transit.mjs';
          import scene from './data/scene.json' with {type:'json'};
          for(const route of scene.routes) {
            const {distances,points}=prepare(route);
            const poses=[];
            for(let i=1;i<points.length;i++) {
              if(points[i-1][3]!=='street') continue;
              const start=distances[i-1], n=Math.ceil((distances[i]-start)*2);
              for(let k=0;k<=n;k++) {
                const d=start+(distances[i]-start)*k/n;
                const {at,heading}=position(route,d);
                poses.push([d,...at,heading]);
              }
            }
            // Preserve the tight inbound clearance identified between grid samples.
            if(route.id==="F-inbound") {
              const {at,heading}=position(route,1683.825);
              poses.push([1683.825,...at,heading]);
            }
            if(poses.length) console.log(JSON.stringify([route.id,poses]));
          }
        """
        rows = subprocess.check_output(["node", "--input-type=module", "-e", script],
                                       cwd=HERE, text=True).splitlines()
        self.assertEqual(len(rows), 6)
        tree = STRtree([Polygon(b["rings"][0], b["rings"][1:]) for b in self.blocks])
        for name, poses in map(json.loads, rows):
            half = 6 if name.startswith("14-") else 8.5
            for distance, x, y, z, angle in poses:
                u, v = math.sin(math.radians(angle)), math.cos(math.radians(angle))
                body = Polygon([(x+a*u-b*v, y+a*v+b*u) for a, b in
                                [(half, 1.35), (-half, 1.35), (-half, -1.35), (half, -1.35)]])
                for i in tree.query(body, predicate="intersects"):
                    block = self.blocks[i]
                    self.assertTrue(block["top"] < z+1.3 or block["base"] > z+4.625,
                                    f"{name} at {distance:.1f} m intersects {block['id']}")
            print(name, len(poses), "body poses clear")

    def test_water_and_seams(self):
        mesh = self.data["terrain"]
        vertices, indices = mesh["vertices"], mesh["indices"]
        tris = [Polygon([vertices[j][:2] for j in indices[i:i+3]]) for i in range(0, len(indices), 3)]
        land = union_all(tris)
        self.assertAlmostEqual(land.area, sum(t.area for t in tris), delta=1)
        for b in self.blocks:
            self.assertTrue(land.covers(Polygon(b["rings"][0], b["rings"][1:])), b["id"])
        manifest = json.loads((HERE / "data/manifest.json").read_text())
        self.assertCountEqual(manifest["omittedUnsupported"], ["53603-0-0", "53732-0-0"])
        self.assertFalse(land.contains(Point(2360, 2300)))
        self.assertTrue(land.contains(Point(1898, 1877)))
        self.assertTrue(land.contains(Point(2000, 1983)))

    def test_missing_and_unpinned(self):
        with tempfile.TemporaryDirectory() as directory:
            name = next(iter(SOURCES))
            with self.assertRaisesRegex(SystemExit, "Missing source"):
                read(name, Path(directory))
            path = Path(directory) / name
            path.parent.mkdir(parents=True)
            path.write_bytes(b"changed")
            with self.assertRaisesRegex(SystemExit, "Source changed"):
                read(name, Path(directory))


if __name__ == "__main__":
    unittest.main()
