"""One recorded reply, moved to now. A Caltrain waits at 4th & King for a departure up to 45 minutes away, and another's report is four minutes old."""
import copy, json, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE = "https://tiny-transit.ethanasm.me/api/"
TAPE = json.loads((Path(__file__).parent / "tape.json").read_text())
made = max(v["time"] for v in TAPE["vehicles"])
leaves = (int(time.time()) // 60 + 45) * 60

def city():
    c, now = copy.deepcopy(TAPE), time.time()
    for v in c["vehicles"]:
        v.pop("previous", None)
        v["time"] += now - 30 - made
        for run in (v, v.get("next") or {}):
            if run.get("stops"): run["stops"] = {k: t + now - 30 - made for k, t in run["stops"].items()}
        if v["line"] == "Caltrain": v["time"] = now - 240
        if v.get("timetable"): v["timetable"] = {"4th & King": leaves, "22nd Street": leaves + 300}
    return c

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        raw = json.dumps(city()).encode() if path.endswith("sf-vehicles") else urllib.request.urlopen(urllib.request.Request(BASE + path.split("/")[-1], headers={"User-Agent": "tiny-transit-ci"}), timeout=30).read()
        self.send_response(200)
        for k, v in {"Content-Type": "application/json", "Content-Length": len(raw)}.items(): self.send_header(k, str(v))
        self.end_headers(); self.wfile.write(raw)
    def log_message(self, *a): pass

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
