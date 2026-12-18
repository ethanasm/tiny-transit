"""Order bus platforms from GTFS passenger service, independent of map geometry."""

from collections import Counter, defaultdict


def ordered_stops(lines, trips, times, locations):
    runs = {
        t["trip_id"]: (lines[t["route_id"]], int(t["direction_id"]))
        for t in trips
        if t["route_id"] in lines
    }
    calls = defaultdict(list)
    for row in times:
        trip, sid = row["trip_id"], row["stop_id"]
        if trip not in runs or sid not in locations:
            continue
        if (row.get("pickup_type"), row.get("drop_off_type")) == ("1", "1"):
            continue
        calls[trip].append((int(row["stop_sequence"]), sid))

    patterns = defaultdict(Counter)
    for trip, sequence in calls.items():
        pattern = tuple(sid for _, sid in sorted(sequence))
        patterns[runs[trip]][pattern] += 1
    result = defaultdict(list)
    for (line, direction), counts in sorted(patterns.items()):
        # Preserve repeated visits on the primary run. Include each additional
        # platform once, marked so a branch never extends the main itinerary.
        seen = set()
        for index, (pattern, _) in enumerate(counts.most_common()):
            for sid in pattern:
                if index and sid in seen:
                    continue
                call = {**locations[sid], "direction": direction}
                if index:
                    call["variant"] = True
                result[line].append(call)
                seen.add(sid)
    return result
