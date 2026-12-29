"""Records the live API for a few minutes, then replays it, its times moved to now. Each GET /reset starts the replay over."""
import json, sys, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = "https://tiny-transit.ethanasm.me/api/"
get = lambda p: json.load(urllib.request.urlopen(urllib.request.Request(BASE + p, headers={"User-Agent": "tiny-transit-ci"}), timeout=30))
PATHS = ("snapshot", "sf-vehicles?buses=1")
STATIC, TAPE, SECONDS = get("static"), [], int(sys.argv[1])
start = {"at": time.time()}

def record():
    end = time.time() + SECONDS
    while time.time() < end:
        try: TAPE.append((time.time(), {p.split("?")[0]: get(p) for p in PATHS}))
        except Exception as e: print("missed a poll", e, flush=True)
        time.sleep(15)
    print("recorded", len(TAPE), "polls", flush=True)

def moved(v, d):
    if isinstance(v, dict): return {k: moved(x, d) for k, x in v.items()}
    if isinstance(v, list): return [moved(x, d) for x in v]
    return v + d if isinstance(v, (int, float)) and not isinstance(v, bool) and 1.6e9 < v < 2.2e9 else v

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        name = self.path.split("?")[0].split("/")[-1]
        now = time.time()
        if name == "reset": start["at"] = now; body = {"polls": len(TAPE)}
        elif name == "static": body = STATIC
        elif TAPE and name in TAPE[0][1]:
            into = now - start["at"]
            data = [d for t, d in TAPE if t - TAPE[0][0] <= into][-1]
            body = moved(data[name], int(start["at"] - TAPE[0][0]))
        else: return self.send_error(404)
        raw = json.dumps(body).encode()
        self.send_response(200)
        for k, v in {"Content-Type": "application/json", "Content-Length": len(raw)}.items(): self.send_header(k, str(v))
        self.end_headers(); self.wfile.write(raw)
    def log_message(self, *a): pass

threading.Thread(target=record, daemon=True).start()
ThreadingHTTPServer(("127.0.0.1", 8787), Handler).serve_forever()
