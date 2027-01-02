"""One recorded reply, moved to now. Everything else comes from the live site, but for the notices, which need a pass."""
import json, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE = "https://tiny-transit.ethanasm.me/api/"
TAPE = json.loads((Path(__file__).parent / "tape.json").read_text())
made = TAPE.pop("made")
CORRIDOR = json.loads((Path(__file__).parent / "snapshot.json").read_text())
QUIET = {"known": True, "items": []}
SERVICE = {"notices": {"muni": QUIET, "bart": QUIET}, "elevators": {"known": True, "text": "", "stations": []}}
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
    def paid(self): return (self.headers.get("Authorization") or "").endswith(".shots")
    def do_POST(self):
        if mode == "down": self.close_connection = True; self.connection.close(); return
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if self.path.endswith("/pass"): return self.reply(json.dumps({"pass": f"{int(time.time()) + 3600}.shots"}).encode())
        self.reply(b"{}")
    def do_GET(self):
        global mode
        path = self.path.split("?")[0].removeprefix("/api")
        if path in ("/down", "/up", "/locked", "/stale"):
            mode = path[1:]
            return self.reply(b"")
        if mode == "down":  # As with no signal: the connection just drops.
            self.close_connection = True; self.connection.close(); return
        if path.endswith("sf-vehicles"):
            if mode == "locked" or not self.paid(): return self.reply(b'{"error":"subscription"}', 402)
            # The reports stay as old as they were, however slow the simulator is.
            return self.reply(json.dumps(moved(TAPE, int(time.time()) - int(made)) | ({"stale": {"muni": True, "bart": False}} if mode == "stale" else {})).encode())
        # Payment is switched off here, as on a Worker without billing. Locked, the live site's own answer.
        if path.endswith("/account") and mode != "locked": return self.reply(b'{"error":"not found"}', 404)
        if path.endswith("/snapshot"):
            if mode == "locked" or not self.paid(): return self.reply(b'{"error":"subscription"}', 402)
            return self.reply(json.dumps(moved(CORRIDOR, int(time.time()) - int(CORRIDOR["generatedAt"]))).encode())
        if path.endswith("public/service"): return self.reply(json.dumps(SERVICE).encode())
        try:
            self.reply(urllib.request.urlopen(urllib.request.Request(BASE + path.lstrip("/"), headers={"User-Agent": "tiny-transit-ci"}), timeout=30).read())
        except urllib.error.HTTPError as e: self.reply(e.read(), e.code if e.code != 402 or mode == "locked" else 503)
    def log_message(self, *a): print(time.strftime("%X"), mode, self.command, self.path, (self.headers.get("User-Agent") or "")[:40], flush=True)

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
