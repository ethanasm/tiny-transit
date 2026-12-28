"""Bus stop order and coverage checks without terrain or schedule downloads."""

import json
import unittest
from pathlib import Path

from bus_stops import ordered_stops

# Matches UNSCHEDULED in bus.py, which needs the terrain tiles to import.
UNSCHEDULED = ("KLM", "LBUS")


class BusStopTests(unittest.TestCase):
    def test_loop_branches_and_passenger_stops(self):
        locations = {sid: {"name": sid} for sid in "ABCD"}
        trips = [
            {"trip_id": tid, "direction_id": direction, "route_id": "120-274"}
            for tid, direction in [("loop", 0), ("repeat", 0), ("branch", 0), ("back", 1)]
        ]
        times = [
            {"trip_id": tid, "stop_sequence": str(i), "stop_id": sid}
            for tid, pattern in [
                ("branch", "ACB"),
                ("loop", "ABA"),
                ("repeat", "ABA"),
                ("back", "BXDA"),
                ("other", "C"),
            ]
            for i, sid in enumerate(pattern, 9)
        ]
        for row in times:
            if row["stop_id"] == "D":
                row.update(pickup_type="1", drop_off_type="1")
            elif row["stop_id"] == "C":
                row.update(pickup_type="1", drop_off_type="0")
        result = ordered_stops({"120-274": "GG:120"}, trips, reversed(times), locations)
        self.assertEqual(set(result), {"GG:120"})
        self.assertEqual(
            result["GG:120"],
            [
                {"name": "A", "direction": 0},
                {"name": "B", "direction": 0},
                {"name": "A", "direction": 0},
                {"name": "C", "direction": 0, "variant": True},
                {"name": "B", "direction": 1},
                {"name": "A", "direction": 1},
            ],
        )

    def test_shipped_stops(self):
        path = Path(__file__).resolve().parents[2] / "web/public/sf/bus.json"
        routes = json.loads(path.read_bytes())["routes"]
        stops = {r["line"]: r.get("stops", []) for r in routes}
        for line, calls in stops.items():
            self.assertEqual(bool(calls), line not in UNSCHEDULED, line)
            for stop in calls:
                self.assertTrue(stop["name"].strip())
                self.assertIn(stop["direction"], (0, 1))
                self.assertTrue(0 <= stop["x"] <= 1500)
                self.assertTrue(0 <= stop["y"] <= 1080)
        # A bus can be tapped in any direction that is drawn. SamTrans can
        # cross a corner of the map without stopping, but Muni never does.
        for route in routes:
            if ":" not in route["line"] and route["line"] not in UNSCHEDULED:
                served = {s["direction"] for s in route.get("stops", [])}
                self.assertLessEqual(set(route["directions"]), served, route["line"])
        # Distinct operator namespaces even for the same route number.
        self.assertIn("Golden Gate Bridge Toll Plaza", {s["name"] for s in stops["GG:120"]})
        self.assertIn("Mission St & Sickles Ave", {s["name"] for s in stops["SM:120"]})
        for line in ("GG:101", "SM:292"):
            self.assertEqual({s["direction"] for s in stops[line]}, {0, 1})
