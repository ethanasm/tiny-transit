"""One recorded reply without buses, moved to now, with BART's trains as this branch's Worker sends them."""
import json, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE = "https://tiny-transit.ethanasm.me/api/"
TAPE = (Path(__file__).parent / "tape.json").read_text()
made = json.loads(TAPE)["now"]

def moved(x, by):
    if isinstance(x, dict): return {k: moved(v, by) for k, v in x.items()}
    if isinstance(x, list): return [moved(v, by) for v in x]
    return x + by if isinstance(x, (int, float)) and not isinstance(x, bool) and x > 1.7e9 else x

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        # Every reply is the recording again, so both apps show the same minutes.
        raw = json.dumps(moved(json.loads(TAPE), time.time() - made)).encode() if path.endswith("sf-vehicles") else urllib.request.urlopen(urllib.request.Request(BASE + path.split("/")[-1], headers={"User-Agent": "tiny-transit-ci"}), timeout=30).read()
        self.send_response(200)
        for k, v in {"Content-Type": "application/json", "Content-Length": len(raw)}.items(): self.send_header(k, str(v))
        self.end_headers(); self.wfile.write(raw)
    def log_message(self, *a): pass

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
