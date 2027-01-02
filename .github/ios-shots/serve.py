"""One recorded reply, moved to now. Everything else comes from the live site, but for the notices, which need a pass."""
import json, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE = "https://tiny-transit.ethanasm.me/api/"
TAPE = json.loads((Path(__file__).parent / "tape.json").read_text())
made = TAPE.pop("made")
CORRIDOR = json.loads((Path(__file__).parent / "snapshot.json").read_text())
STOP, WEST = "Haight St & Pierce St", 16
OUT = "There is 1 elevator out of service at this time: 16TH: Station - Richmond/Bay Point"

def service(now):
    """A trip on the 7 that won't run, a notice about the 7 and one elevator that is out."""
    due = [11156, WEST, now + 18 * 60] + [9] * 30
    return {"generatedAt": now, "notices": {
        "muni": {"time": now - 12, "known": True, "items": [{"id": "1", "header": "7 Haight-Noriega: stop moved", "description": "The stop at Haight and Fillmore is moved half a block west until 5 PM because of street work. " * 3, "url": "https://www.sfmta.com", "about": [{"line": "7"}]}]},
        "bart": {"time": now - 16, "known": True, "items": []}},
        "elevators": {"time": now - 38, "known": True, "text": OUT, "stations": ["16TH"]},
        "trips": {"time": now - 12, "known": True, "cancelled": [{"tripId": "a", "line": "7", "direction": 0, "serviceDay": "20270102", "due": due}], "skipping": []},
        "trains": {"time": now - 14, "known": True, "cancelled": []}}

def trains(now):
    to = {v["id"][5:]: v.get("destination", "") for v in TAPE["vehicles"] + TAPE["upcoming"] if str(v.get("id")).startswith("bart:")}
    ids, south = sorted(to), ("Daly City", "Millbrae", "San Francisco")
    return {"time": now - 9, "known": True, "trains": {i: {"cars": 10, "delay": 190} for i in ids}, "platforms": {i: {"16TH": "1" if to[i].startswith(south) else "2"} for i in ids}}

def spacing(now):
    who = lambda n: {"tripId": n, "vehicleId": "muni:" + n}
    base = {"line": "7", "direction": 0, "stopId": "1", "stop": STOP, "time": now - 18, "expires": now + 300}
    pair = lambda a, b, at, s: base | {"first": who(a), "second": who(b), "at": now + at * 60, "seconds": s * 60, "usual": 720}
    return {"time": now - 18, "expires": now + 300, "known": True, "judged": ["7"], "late": [base | who("6523") | {"at": now + 1200, "seconds": 300}],
            "bunches": [pair("6567", "6576", 7, 2)], "gaps": [pair("6576", "6594", 9, 25)]}
start = int(time.time())
mode = "up"

def moved(x, by):
    if isinstance(x, dict): return {k: moved(v, by) for k, v in x.items()}
    if isinstance(x, list): return [moved(v, by) for v in x]
    return x + by if isinstance(x, (int, float)) and not isinstance(x, bool) and x > 1.7e9 else x

class Handler(BaseHTTPRequestHandler):
    def reply(self, raw, status=200):
        self.send_response(status)
        for k, v in {"Content-Type": "application/json", "Content-Length": len(raw)}.items(): self.send_header(k, str(v))
        self.end_headers(); self.wfile.write(raw)
    def do_GET(self):
        global mode
        path = self.path.split("?")[0].removeprefix("/api")
        if path in ("/down", "/up", "/open", "/locked", "/stale"):
            mode = path[1:]
            return self.reply(b"")
        if mode == "down":  # As with no signal: the connection just drops.
            self.close_connection = True; self.connection.close(); return
        if path.endswith("sf-vehicles"):
            if mode == "locked": return self.reply(b'{"error":"subscription"}', 402)
            # The reports stay as old as they were, however slow the simulator is.
            return self.reply(json.dumps(moved(TAPE, int(time.time()) - int(made)) | ({"stale": {"muni": True, "bart": False}} if mode == "stale" else {})).encode())
        # After "open" payment is switched off, which unlocks the app again. Otherwise it is the live site's own answer.
        if path.endswith("/account") and mode == "open": return self.reply(b'{"error":"not found"}', 404)
        if path.endswith("/snapshot"):
            if mode == "locked": return self.reply(b'{"error":"subscription"}', 402)
            return self.reply(json.dumps(moved(CORRIDOR, int(time.time()) - int(CORRIDOR["generatedAt"]))).encode())
        if path.endswith("public/service"): return self.reply(json.dumps(service(int(time.time()))).encode())
        if path.endswith("bart-trains"): return self.reply(json.dumps(trains(int(time.time()))).encode())
        if path.endswith("muni-spacing"): return self.reply(json.dumps(spacing(int(time.time()))).encode())
        try:
            self.reply(urllib.request.urlopen(urllib.request.Request(BASE + path.lstrip("/"), headers={"User-Agent": "tiny-transit-ci"}), timeout=30).read())
        except urllib.error.HTTPError as e: self.reply(e.read(), e.code if e.code != 402 or mode == "locked" else 503)
    def log_message(self, *a): print(mode, self.path, flush=True)

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
