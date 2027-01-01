"""Compile Muni's bus timetable for the trip planner, from 511's Muni feed.

Usage: python3 tools/city/timetable.py .local/coverage/SF.zip

Run it after art/sf/bus.py, whose lists of stops it points into. shared/src/city-timetable.ts reads it.
"""
import csv
import datetime
import io
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path
from zipfile import ZipFile
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "shared/data/city-timetable.json"
ZONE = ZoneInfo("America/Los_Angeles")
# Times are kept to ten seconds, as the live predictions are.
STEP = 10
# JSON writes each of these as one character. The first half ends a number, the second carries on.
DIGITS = [chr(c) for c in range(35, 127) if c != 92][:90]
HALF = 45


def rows(feed, table):
    with io.TextIOWrapper(feed.open(table + ".txt"), encoding="utf-8-sig") as stream:
        yield from csv.DictReader(stream)


def pack(numbers):
    out = []
    for n in numbers:
        if n < 0:
            raise ValueError("Only counts up")
        while n >= HALF:
            out.append(DIGITS[HALF + n % HALF])
            n //= HALF
        out.append(DIGITS[n])
    return "".join(out)


def stops_key(stops):
    """As stopsKey in shared/src/city-bus-times.ts."""
    key = 5381
    for s in stops:
        for c in f'{s["name"]}|{s["direction"]}{"v" if s.get("variant") else ""}':
            key = (key * 33 + ord(c)) % 1_000_003
    return key


def seconds(clock):
    h, m, s = map(int, clock.split(":"))
    return h * 3600 + m * 60 + s


def service_days(calendar, exceptions):
    """Each date with its services. GTFS counts a day's times from noon less twelve hours, not midnight."""
    days = defaultdict(set)
    names = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
    parse = lambda d: datetime.datetime.strptime(d, "%Y%m%d").date()
    for c in calendar:
        day, end = parse(c["start_date"]), parse(c["end_date"])
        while day <= end:
            if c[names[day.weekday()]] == "1":
                days[day].add(c["service_id"])
            day += datetime.timedelta(1)
    for e in exceptions:
        (days[parse(e["date"])].add if e["exception_type"] == "1" else days[parse(e["date"])].discard)(e["service_id"])
    noon = lambda d: int(datetime.datetime(d.year, d.month, d.day, 12, tzinfo=ZONE).timestamp())
    return [(noon(d) - 43200, sorted(s)) for d, s in sorted(days.items()) if s]


def place(calls, places):
    """A trip's stops as places in the line's list. A loop calls at one twice, and a branch's are listed last."""
    out, last = [], -1
    for sid, at in calls:
        found = places.get(sid)
        if found:
            last = next((i for i in found if i > last), found[0])
            out.append((last, at))
    return out


def restricted(sequence):
    """A trip's stops, in order, where nobody can board or nobody can get off. At its first and last that changes nothing."""
    ordered = sorted(sequence)
    return [c for i, c in enumerate(ordered) if (i < len(ordered) - 1 and c[3] != "0") or (i and c[4] != "0")]


def compile_times(routes, codes, feed):
    lists = {r["line"]: r["stops"] for r in routes if r.get("stops") and ":" not in r["line"]}
    code = {s["stop_id"]: s["stop_code"] for s in rows(feed, "stops")}
    places = defaultdict(lambda: defaultdict(list))
    for line, stops in lists.items():
        for i, (stop, c) in enumerate(zip(stops, codes[line], strict=True)):
            if c:
                places[line, stop["direction"]][c].append(i)
    trips = {t["trip_id"]: t for t in rows(feed, "trips") if t["route_id"] in lists}
    calls = defaultdict(list)
    for r in rows(feed, "stop_times"):
        # No value means a regular stop, as 0 does. 2 and 3 have to be arranged, which the planner can't do.
        kinds = (r.get("pickup_type") or "0", r.get("drop_off_type") or "0")
        if r["trip_id"] in trips and kinds != ("1", "1"):
            calls[r["trip_id"]].append((int(r["stop_sequence"]), code[r["stop_id"]], seconds(r["departure_time"]), *kinds))
    # Neither the timetable nor Muni's predictions tell the planner about these, so it would send riders there.
    found = Counter((trips[tid]["route_id"], c[1]) for tid, sequence in calls.items() for c in restricted(sequence))
    if found:
        raise SystemExit("Riders can't always board or get off here, and the trip planner doesn't know that. Teach it first:\n" +
                         "\n".join(f"{line} at stop {stop}: {n} trips" for (line, stop), n in sorted(found.items())))
    days = service_days(rows(feed, "calendar"), rows(feed, "calendar_dates"))
    services = sorted({s for _, each in days for s in each})
    runs = defaultdict(lambda: defaultdict(list))
    signs = defaultdict(Counter)
    for tid, sequence in calls.items():
        t = trips[tid]
        if t["service_id"] not in services:
            continue
        line, direction = t["route_id"], int(t["direction_id"])
        at = place([(c, s) for _, c, s, *_ in sorted(sequence)], places[line, direction])
        if len(at) < 2:
            continue
        steps = [round(s / STEP) for _, s in at]
        run = (line, direction, tuple(i for i, _ in at))
        profile = tuple(b - a for a, b in zip(steps, steps[1:]))
        runs[run][t["service_id"]].append((steps[0], profile))
        signs[run][t["trip_headsign"].replace(" + ", " & ")] += 1
    lines = {}
    for (line, direction, stops), by_service in sorted(runs.items()):
        profiles = [p for p, _ in Counter(p for each in by_service.values() for _, p in each).most_common()]
        number = {p: i for i, p in enumerate(profiles)}
        starts = []
        for service in services:
            last, packed = 0, []
            for start, profile in sorted(by_service.get(service, [])):
                packed += [start - last, number[profile]]
                last = start
            starts.append(pack(packed))
        entry = lines.setdefault(line, {"key": stops_key(lists[line]), "runs": []})
        entry["runs"].append([direction, signs[line, direction, stops].most_common(1)[0][0], list(stops), [pack(p) for p in profiles], starts])
    info = next(rows(feed, "feed_info"))
    return {
        "version": info["feed_version"],
        "days": [[base, [services.index(s) for s in each]] for base, each in days],
        "lines": lines,
    }


if __name__ == "__main__":
    routes = json.loads((ROOT / "web/public/sf/bus.json").read_text())["routes"]
    codes = json.loads((ROOT / "worker/src/sf-bus-stops.json").read_text())
    with ZipFile(sys.argv[1]) as feed:
        data = compile_times(routes, codes, feed)
    head = ",\n".join(f"{json.dumps(k)}: {json.dumps(data[k], separators=(',', ':'))}" for k in ("version", "days"))
    body = ",\n".join(f"{json.dumps(k)}: {json.dumps(v, separators=(',', ':'))}" for k, v in data["lines"].items())
    OUT.write_text("{\n" + head + ',\n"lines": {\n' + body + "\n}\n}\n")
    missing = [r["line"] for r in routes if r.get("stops") and ":" not in r["line"] and r["line"] not in data["lines"]]
    print(f"{len(data['lines'])} lines, {sum(len(v['runs']) for v in data['lines'].values())} stopping patterns, {len(data['days'])} days")
    if missing:
        print("No trips for " + ", ".join(missing))
