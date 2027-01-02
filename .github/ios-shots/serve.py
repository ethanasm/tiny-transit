"""One recorded reply, moved to now. Everything else comes from the live site, but for the notices, which need a pass."""
import json, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE = "https://tiny-transit.ethanasm.me/api/"
TAPE = json.loads((Path(__file__).parent / "tape.json").read_text())
made = TAPE.pop("made")
CORRIDOR = json.loads((Path(__file__).parent / "snapshot.json").read_text())
QUIET = {"known": True, "items": []}
SERVICE = {"notices": {"muni": QUIET, "bart": QUIET}, "elevators": {"known": True, "text": "All elevators are in service.", "stations": []}}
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
        if path in ("/down", "/up", "/open", "/locked", "/stale", "/closed", "/quiet"):
            mode = path[1:]
            return self.reply(b"")
        if path == "/trip":
            trip = json.loads((Path(__file__).parent / "trip.json").read_text())
            return self.reply(json.dumps(moved(trip, int(time.time()) - int(trip.pop("made")))).encode())
        if mode == "down":  # As with no signal: the connection just drops.
            self.close_connection = True; self.connection.close(); return
        if path.endswith("public/sf-vehicles"):
            if mode == "closed": return self.reply(b'{"error":"subscription"}', 402)
            by = int(time.time()) - int(made) - (900 if mode == "quiet" else 0)
            keep = ("id", "line", "mode", "destination", "direction", "x", "y", "angle", "time", "previous", "idle", "service")
            # Without the two at Castro, the end of the F, so that the F found has stops ahead.
            cars = [{k: v for k, v in moved(c, by).items() if k in keep} for c in TAPE["vehicles"] if c["id"] not in ("muni:1051", "muni:1070")]
            return self.reply(json.dumps({"generatedAt": int(time.time()), "vehicles": cars, "stale": {"muni": False, "bart": False}}).encode())
        if path.endswith("sf-vehicles"):
            if mode in ("locked", "closed"): return self.reply(b'{"error":"subscription"}', 402)
            # The reports stay as old as they were, however slow the simulator is.
            return self.reply(json.dumps(moved(TAPE, int(time.time()) - int(made)) | ({"stale": {"muni": True, "bart": False}} if mode == "stale" else {})).encode())
        # After "open" payment is switched off, which unlocks the app again. Otherwise it is the live site's own answer.
        if path.endswith("/account") and mode == "open": return self.reply(b'{"error":"not found"}', 404)
        if path.endswith("/snapshot"):
            if mode in ("locked", "closed"): return self.reply(b'{"error":"subscription"}', 402)
            return self.reply(json.dumps(moved(CORRIDOR, int(time.time()) - int(CORRIDOR["generatedAt"]))).encode())
        if path.endswith("public/service"): return self.reply(json.dumps(SERVICE | {"generatedAt": int(time.time())}).encode())
        try:
            self.reply(urllib.request.urlopen(urllib.request.Request(BASE + path.lstrip("/"), headers={"User-Agent": "tiny-transit-ci"}), timeout=30).read())
        except urllib.error.HTTPError as e: self.reply(e.read(), e.code if e.code != 402 or mode in ("locked", "closed") else 503)
    def log_message(self, *a): print(mode, self.path, flush=True)

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
