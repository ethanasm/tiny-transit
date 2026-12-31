"""One recorded reply, moved to now, for both apps. Everything else comes from the live site."""
import json, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE = "https://tiny-transit.ethanasm.me/api/"
TAPE = json.loads((Path(__file__).parent / "tape.json").read_text())
made = max(v["time"] for v in TAPE["vehicles"])

def moved(x, by):
    if isinstance(x, dict): return {k: moved(v, by) for k, v in x.items()}
    if isinstance(x, list): return [moved(v, by) for v in x]
    return x + by if isinstance(x, (int, float)) and not isinstance(x, bool) and x > 1.7e9 else x

down = False

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        global down
        path = self.path.split("?")[0]
        if path in ("/down", "/up"):
            down = path == "/down"
            self.send_response(200); self.send_header("Content-Length", "0"); self.end_headers(); return
        if down:  # As with no signal: the connection just drops.
            self.close_connection = True; self.connection.close(); return
        # The reports stay 20 s old, and the predictions stay as far off, however slow the simulator is.
        by = int(time.time()) - 20 - int(made)
        raw = json.dumps(moved(TAPE, by)).encode() if path.endswith("sf-vehicles") else urllib.request.urlopen(
            urllib.request.Request(BASE + path.split("/")[-1], headers={"User-Agent": "tiny-transit-ci"}), timeout=30).read()
        self.send_response(200)
        for k, v in {"Content-Type": "application/json", "Content-Length": len(raw)}.items(): self.send_header(k, str(v))
        self.end_headers(); self.wfile.write(raw)
    def log_message(self, *a): pass

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
