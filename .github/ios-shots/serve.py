"""The live API, but with a few M and K trains that run to a fixed timetable. GET /at?s=N sets the time on it."""
import json, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

BASE = "https://tiny-transit.ethanasm.me/api/"
TAPE = json.loads((Path(__file__).parent / "tape.json").read_text())
# Seconds after the start of the timetable at which each train calls at Church.
TRAINS = [("M", "muni:2041", 560), ("M", "muni:2077", 1160), ("M", "muni:2010", 1880), ("K", "muni:2025", 860), ("K", "muni:2112", 1500)]
start = time.time()

def city():
    now, out = int(time.time()), []
    for line, id, church in TRAINS:
        run = TAPE[line]
        begin = start + church - run["calls"]["Church"]
        fixes = [p for p in run["pos"] if begin + p[0] <= now]
        if not fixes or now > begin + run["pos"][-1][0]: continue
        _, x, y, angle = fixes[-1]
        stops = {n: int(begin + t) for n, t in run["calls"].items() if begin + t >= now - 20}
        out.append(dict(id=id, line=line, mode="metro", destination=run["destination"], direction=1, x=x, y=y, angle=angle, time=now, stops=stops))
    return {"vehicles": out, "generatedAt": now}

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        global start
        url = urlparse(self.path)
        if url.path == "/at":
            start = time.time() - float(parse_qs(url.query)["s"][0]); raw = b"{}"
        elif url.path.endswith("sf-vehicles"): raw = json.dumps(city()).encode()
        else: raw = urllib.request.urlopen(urllib.request.Request(BASE + url.path.split("/")[-1], headers={"User-Agent": "tiny-transit-ci"}), timeout=30).read()
        self.send_response(200)
        for k, v in {"Content-Type": "application/json", "Content-Length": len(raw)}.items(): self.send_header(k, str(v))
        self.end_headers(); self.wfile.write(raw)
    def log_message(self, *a): pass

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
