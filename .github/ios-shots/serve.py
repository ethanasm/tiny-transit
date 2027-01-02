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
# Shared rides, which the live site has switched off: on, off, full (ten are open) or stuck (a link can't be ended).
sharing = "on"
rides = {}
# An account with displays, once asked for.
member = False
displays = []

def moved(x, by):
    if isinstance(x, dict): return {k: moved(v, by) for k, v in x.items()}
    if isinstance(x, list): return [moved(v, by) for v in x]
    return x + by if isinstance(x, (int, float)) and not isinstance(x, bool) and x > 1.7e9 else x

def shifted(tape):
    """The first train of the trip, later than it was or gone already."""
    by = {"late": 420, "gone": -450}.get(mode, 0)
    if not by: return tape
    def one(v):
        if v["id"] != "muni:2124": return v
        v = dict(v)
        # One that has left is past the stop on the map too, or it would count as a slow one that is still coming.
        if mode == "gone": v |= {"x": 861, "y": 494, "angle": 54}
        v["stops"] = {k: t + by for k, t in v["stops"].items()}
        return v
    return tape | {"vehicles": [one(v) for v in tape["vehicles"]]}

class Handler(BaseHTTPRequestHandler):
    def reply(self, raw, status=200):
        self.send_response(status)
        for k, v in {"Content-Type": "application/json", "Content-Length": len(raw)}.items(): self.send_header(k, str(v))
        self.end_headers(); self.wfile.write(raw)
    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        now = int(time.time())
        if self.path == "/api/board/find": return self.reply(json.dumps({"id": "w1", "kind": "tv", "startedAt": now - 12}).encode())
        if self.path == "/api/board/confirm":
            displays.append({"id": "d1", "kind": "tv", "seenAt": now})
            return self.reply(b"{}")
        if self.path == "/api/board/remove":
            displays.clear()
            return self.reply(b"{}")
        if self.path != "/api/ride" or sharing == "off": return self.reply(b'{"error":"not found"}', 404)
        if mode == "down": self.close_connection = True; self.connection.close(); return
        if sharing == "full": return self.reply(b'{"error":"too many"}', 429)
        n = len(rides) + 1
        made = {"link": f"picture-link-{n}", "key": f"picture-key-{n}", "expiresAt": int(time.time()) + 7200}
        rides[made["key"]] = made["link"]
        self.reply(json.dumps(made).encode(), 201)
    def do_DELETE(self):
        if self.path != "/api/ride": return self.reply(b'{"error":"not found"}', 404)
        if mode == "down" or sharing == "stuck": return self.reply(b'{"error":"unavailable"}', 503)
        self.reply(b"{}", 200 if rides.pop(self.headers.get("ride-key"), None) else 410)
    def do_GET(self):
        global mode, sharing, member
        path = self.path.split("?")[0].removeprefix("/api")
        if path.startswith("/share-"):
            sharing = path.removeprefix("/share-")
            return self.reply(b"")
        if path in ("/member", "/nobody"):
            member = path == "/member"; displays.clear()
            return self.reply(b"")
        if path == "/board/displays": return self.reply(json.dumps({"displays": displays}).encode())
        if path == "/account" and member:
            return self.reply(json.dumps({"signedIn": True, "id": "u1", "providers": ["google", "apple"], "identities": [{"provider": "google", "email": "rider@example.com"}], "access": True, "free": False, "board": True,
                "subscriptions": [{"store": "app_store", "plan": "yearly", "trial": False, "expiresAt": time.time() + 90 * 86400, "willRenew": True, "paymentProblem": False}]}).encode())
        if path == "/ride" and mode != "down":
            if sharing == "off": return self.reply(b'{"error":"not found"}', 404)
            token = self.headers.get("ride-token")
            if not token: return self.reply(b'{"error":"bad request"}', 400)
            return self.reply(b"{}", 200 if token in rides.values() else 410)
        if path in ("/down", "/up", "/open", "/locked", "/stale", "/late", "/gone"):
            mode = path[1:]
            return self.reply(b"")
        if path == "/trip":
            trip = json.loads((Path(__file__).parent / "trip.json").read_text())
            return self.reply(json.dumps(moved(trip, int(time.time()) - int(trip.pop("made")) - (310 if mode == "gone" else 0))).encode())
        if mode == "down":  # As with no signal: the connection just drops.
            self.close_connection = True; self.connection.close(); return
        if path.endswith("sf-vehicles"):
            if mode == "locked": return self.reply(b'{"error":"subscription"}', 402)
            # The reports stay as old as they were, however slow the simulator is.
            return self.reply(json.dumps(moved(shifted(TAPE), int(time.time()) - int(made)) | ({"stale": {"muni": True, "bart": False}} if mode == "stale" else {})).encode())
        # After "open" payment is switched off, which unlocks the app again. Otherwise it is the live site's own answer.
        if path.endswith("/account") and mode == "open": return self.reply(b'{"error":"not found"}', 404)
        if path.endswith("/snapshot"):
            if mode == "locked": return self.reply(b'{"error":"subscription"}', 402)
            return self.reply(json.dumps(moved(CORRIDOR, int(time.time()) - int(CORRIDOR["generatedAt"]))).encode())
        if path.endswith("public/service"): 
            now = int(time.time())
            return self.reply(json.dumps({"generatedAt": now, "notices": {k: v | {"time": now} for k, v in SERVICE["notices"].items()}, "elevators": SERVICE["elevators"] | {"time": now}}).encode())
        try:
            self.reply(urllib.request.urlopen(urllib.request.Request(BASE + path.lstrip("/"), headers={"User-Agent": "tiny-transit-ci"}), timeout=30).read())
        except urllib.error.HTTPError as e: self.reply(e.read(), e.code if e.code != 402 or mode == "locked" else 503)
    def log_message(self, *a): print(mode, self.path, flush=True)

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
