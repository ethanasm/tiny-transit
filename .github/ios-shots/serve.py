"""Replays one recording of the live API, its times moved to now. 8787: everything. 8788: one bus. 8789: one train."""
import json, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = "https://tiny-transit.ethanasm.me/api/"
get = lambda p: json.load(urllib.request.urlopen(urllib.request.Request(BASE + p, headers={"User-Agent": "tiny-transit-ci"}), timeout=30))
DATA = {p.split("?")[0]: get(p) for p in ("static", "snapshot", "sf-vehicles?buses=1")}
START = time.time()

def moved(v, d):
    if isinstance(v, dict): return {k: moved(x, d) for k, x in v.items()}
    if isinstance(v, list): return [moved(x, d) for x in v]
    return v + d if isinstance(v, (int, float)) and not isinstance(v, bool) and 1.6e9 < v < 2.2e9 else v

ONE = {
    8788: {"id": "muni:1401", "line": "14R", "mode": "bus", "x": 864.0, "y": 515.3, "angle": 32, "direction": 1, "destination": "Main & Mission"},
    8789: {"id": "muni:2001", "line": "N", "x": 853.4, "y": 500.2, "angle": 54, "direction": 1, "destination": "Caltrain/Ballpark"},
}

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        name = self.path.split("/api/")[-1].split("?")[0]
        now, port = time.time(), self.server.server_port
        if name not in DATA: return self.send_error(404)
        body = moved(DATA[name], int(now - START)) if name != "static" else DATA[name]
        if name == "sf-vehicles" and port in ONE: body = {"vehicles": [{**ONE[port], "time": int(now) - 5}]}
        raw = json.dumps(body).encode()
        self.send_response(200)
        for k, v in {"Content-Type": "application/json", "Content-Length": len(raw)}.items(): self.send_header(k, str(v))
        self.end_headers(); self.wfile.write(raw)
    def log_message(self, *a): pass

for port in (8788, 8789): threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever, daemon=True).start()
ThreadingHTTPServer(("127.0.0.1", 8787), Handler).serve_forever()
