"""Recorded replies, moved to now. GET /set?mode=ok|down|bad|behind|night&s=N picks what to send and the seconds since the recording."""
import copy, json, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

BASE = "https://tiny-transit.ethanasm.me/api/"
TAPE = json.loads((Path(__file__).parent / "tape.json").read_text())
made = TAPE["snapshot"]["generatedAt"]
start, mode = time.time(), "ok"

def snapshot():
    s, now = copy.deepcopy(TAPE["snapshot"]), time.time()
    s["generatedAt"] = int(now)
    s["fetchedAt"] = {k: int(now) for k in s["fetchedAt"]}
    for v in s["vehicles"]: v["fixTime"] += now - made
    for t in s["trips"]:
        for p in t["stops"]: p["arrive"] += start - made; p["depart"] += start - made
        t["stops"] = [p for p in t["stops"] if p["depart"] >= now]
    s["trips"] = [t for t in s["trips"] if t["stops"]]
    return s

def city():
    c, now = copy.deepcopy(TAPE["city"]), time.time()
    for v in c["vehicles"]:
        v["time"] += now - made
        if v.get("previous"): v["previous"]["time"] += now - made
        for run in (v, v.get("next") or {}):
            if run.get("stops"): run["stops"] = {k: t + now - made for k, t in run["stops"].items()}
        for run in (v, v.get("later") or {}):
            if run.get("due"): run["due"][2] = int(run["due"][2] + now - made)
    c["stale"] = {"muni": mode == "behind", "bart": False}
    if mode == "bad": c["vehicles"][0]["angle"] = None
    if mode == "night": c["vehicles"] = [dict(id="muni:1", line="NOWL", mode="bus", x=700, y=600, angle=0, time=now - 20)]
    return c

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        global start, mode
        url = urlparse(self.path); status = 200
        if url.path == "/set":
            q = parse_qs(url.query); mode = q["mode"][0]; start = time.time() - float(q.get("s", ["0"])[0]); raw = b"{}"
        elif mode == "down": status, raw = 503, b"{}"
        elif url.path.endswith("sf-vehicles"): raw = json.dumps(city()).encode()
        elif url.path.endswith("snapshot"): raw = json.dumps(snapshot()).encode()
        else: raw = urllib.request.urlopen(urllib.request.Request(BASE + url.path.split("/")[-1], headers={"User-Agent": "tiny-transit-ci"}), timeout=30).read()
        self.send_response(status)
        for k, v in {"Content-Type": "application/json", "Content-Length": len(raw)}.items(): self.send_header(k, str(v))
        self.end_headers(); self.wfile.write(raw)
    def log_message(self, *a): pass

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
