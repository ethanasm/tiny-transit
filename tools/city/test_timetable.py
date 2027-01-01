"""The bus timetable's packing and its days, on a small feed."""
import csv
import io
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from timetable import compile_times, pack, place, service_days


def table(*rows):
    out = io.StringIO()
    writer = csv.DictWriter(out, rows[0])
    writer.writeheader()
    writer.writerows(rows)
    return out.getvalue()


class TimetableTests(unittest.TestCase):
    def test_numbers(self):
        self.assertEqual(pack([0, 44]), "#O")
        self.assertEqual(pack([45]), "P$")
        with self.assertRaises(ValueError):
            pack([-1])

    def test_days_count_from_noon_when_clocks_change(self):
        every = dict.fromkeys(("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"), "1")
        days = service_days(
            [{"service_id": "a", "start_date": "20270313", "end_date": "20270315", **every}],
            [{"service_id": "a", "date": "20270315", "exception_type": "2"}, {"service_id": "b", "date": "20270316", "exception_type": "1"}],
        )
        # The clocks go forward on March 14, so its times count from 11 PM the evening before.
        self.assertEqual([d for d, _ in days], [1805011200 - 86400, 1805011200 - 3600, 1805011200 + 2 * 86400 - 3600])
        self.assertEqual([s for _, s in days], [["a"], ["a"], ["b"]])

    def test_places(self):
        self.assertEqual(place([("a", 1), ("b", 2), ("x", 3), ("a", 4)], {"a": [0, 2], "b": [1]}), [(0, 1), (1, 2), (2, 4)])
        # A branch's stops are listed after the usual ones, so the way goes back in the list.
        self.assertEqual(place([("a", 1), ("v", 2), ("b", 3)], {"a": [0], "v": [5], "b": [1]}), [(0, 1), (5, 2), (1, 3)])

    def test_feed(self):
        names = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
        trips = {"one": ("25:10:00", "25:12:04"), "two": ("08:00:00", "08:02:04")}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "feed.zip"
            with ZipFile(path, "w") as out:
                out.writestr("stops.txt", table({"stop_id": "1", "stop_code": "11"}, {"stop_id": "2", "stop_code": "12"}))
                out.writestr("trips.txt", table(*({"trip_id": t, "route_id": "9", "service_id": "s", "direction_id": "0", "trip_headsign": "A + B"} for t in trips)))
                out.writestr("stop_times.txt", table(*({"trip_id": t, "stop_sequence": i, "stop_id": str(i), "departure_time": at, "pickup_type": "0", "drop_off_type": "0"}
                                                        for t, times in trips.items() for i, at in enumerate(times, 1))))
                out.writestr("calendar.txt", table({"service_id": "s", "start_date": "20270104", "end_date": "20270104", **dict.fromkeys(names, "1")}))
                out.writestr("calendar_dates.txt", "service_id,date,exception_type\n")
                out.writestr("feed_info.txt", table({"feed_version": "v"}))
            routes = [{"line": "9", "stops": [{"name": "a", "direction": 0}, {"name": "b", "direction": 0}]}]
            with ZipFile(path) as feed:
                data = compile_times(routes, {"9": ["11", "12"]}, feed)
        (run,) = data["lines"]["9"]["runs"]
        # Both trips take 120 seconds to the nearest ten. The second starts 17 hours and 10 minutes after the first.
        self.assertEqual(run, [0, "A & B", [0, 1], [pack([12])], [pack([2880, 0, 6180, 0])]])


if __name__ == "__main__":
    unittest.main()
