"""Muni's schedule by trip, on a small feed."""
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from muni_schedule import compile_schedule
from test_timetable import table
from timetable import pack


class MuniScheduleTests(unittest.TestCase):
    def test_feed(self):
        names = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
        never = dict.fromkeys(names, "0")
        # One trip in two services, one that runs past midnight, and one that is never run.
        trips = {"100_M1": ("a", "08:00:00", "08:02:04"), "100_M2": ("b", "08:00:00", "08:02:04"), "103": ("b", "25:10:00", "25:12:04"), "104": ("c", "09:00:00", "09:02:00")}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "feed.zip"
            with ZipFile(path, "w") as out:
                out.writestr("stops.txt", table({"stop_id": "1", "stop_code": "11"}, {"stop_id": "2", "stop_code": "12"}))
                out.writestr("trips.txt", table(*({"trip_id": t, "route_id": "N", "service_id": s, "direction_id": "1"} for t, (s, *_) in trips.items())))
                out.writestr("stop_times.txt", table(*({"trip_id": t, "stop_sequence": i, "stop_id": str(i), "departure_time": at}
                                                        for t, (_, *times) in trips.items() for i, at in enumerate(times, 1))))
                out.writestr("calendar.txt", table({"service_id": "a", "start_date": "20270104", "end_date": "20270104", **never, "monday": "1"}))
                out.writestr("calendar_dates.txt", table({"service_id": "b", "date": "20270105", "exception_type": "1"}))
                out.writestr("feed_info.txt", table({"feed_version": "v"}))
            with ZipFile(path) as feed:
                data = compile_schedule(feed)
        self.assertEqual([each for _, each in data["days"]], [[0], [1]])
        self.assertEqual(data["sets"], [(0, 1), (1,)])
        self.assertEqual(data["lines"], {"N": {"stops": ["11", "12"], "runs": [[1, pack([0, 1]), [pack([12])], pack([100, 2880, 0, 0, 3, 9060, 0, 1])]]}})


if __name__ == "__main__":
    unittest.main()
