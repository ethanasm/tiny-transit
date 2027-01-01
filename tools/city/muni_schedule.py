"""Compile Muni's schedule by trip, for the Worker to tell late, bunched and widely spaced vehicles.

Usage: python3 tools/city/muni_schedule.py .local/coverage/SF.zip

Unlike timetable.py it has the trains too, the ids that Muni's live predictions use, and every stop by its
code. worker/src/muni-schedule.ts reads it.
"""
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path
from zipfile import ZipFile

from timetable import STEP, pack, rows, seconds, service_days

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "worker/src/muni-schedule.json"


def compile_schedule(feed):
    code = {s["stop_id"]: s["stop_code"] for s in rows(feed, "stops")}
    days = service_days(rows(feed, "calendar"), rows(feed, "calendar_dates"))
    services = sorted({s for _, each in days for s in each})
    trips = {t["trip_id"]: t for t in rows(feed, "trips") if t["service_id"] in services}
    calls = defaultdict(list)
    for r in rows(feed, "stop_times"):
        if r["trip_id"] in trips:
            calls[r["trip_id"]].append((int(r["stop_sequence"]), code[r["stop_id"]], seconds(r["departure_time"])))
    # The same trip comes once for each service, under one number with a different ending.
    runs = defaultdict(lambda: defaultdict(set))
    for tid, sequence in calls.items():
        if len(sequence) < 2:
            continue
        t, sequence = trips[tid], sorted(sequence)
        steps = [round(s / STEP) for *_, s in sequence]
        profile = tuple(b - a for a, b in zip(steps, steps[1:]))
        run = (t["route_id"], int(t["direction_id"]), tuple(c for _, c, _ in sequence))
        runs[run][int(tid.split("_")[0]), steps[0], profile].add(services.index(t["service_id"]))
    sets = sorted({tuple(sorted(s)) for each in runs.values() for s in each.values()})
    lines = {}
    for (line, direction, stops), each in sorted(runs.items()):
        entry = lines.setdefault(line, {"stops": [], "runs": []})
        for c in stops:
            if c not in entry["stops"]:
                entry["stops"].append(c)
        profiles = [p for p, _ in Counter(p for _, _, p in each).most_common()]
        number = {p: i for i, p in enumerate(profiles)}
        last, packed = 0, []
        for (tid, start, profile), running in sorted(each.items()):
            packed += [tid - last, start, number[profile], sets.index(tuple(sorted(running)))]
            last = tid
        entry["runs"].append([direction, pack([entry["stops"].index(c) for c in stops]), [pack(p) for p in profiles], pack(packed)])
    return {
        "version": next(rows(feed, "feed_info"))["feed_version"],
        "days": [[base, [services.index(s) for s in each]] for base, each in days],
        "sets": sets,
        "lines": lines,
    }


if __name__ == "__main__":
    with ZipFile(sys.argv[1]) as feed:
        data = compile_schedule(feed)
    head = ",\n".join(f"{json.dumps(k)}: {json.dumps(data[k], separators=(',', ':'))}" for k in ("version", "days", "sets"))
    body = ",\n".join(f"{json.dumps(k)}: {json.dumps(v, separators=(',', ':'))}" for k, v in data["lines"].items())
    OUT.write_text("{\n" + head + ',\n"lines": {\n' + body + "\n}\n}\n")
    print(f"{len(data['lines'])} lines, {sum(len(v['runs']) for v in data['lines'].values())} stopping patterns, {len(data['days'])} days, {OUT.stat().st_size // 1024} KB")
