"""Stands in for the server, for pictures of Metro Board's iPhone screens. Nothing here reaches the live site."""
import json, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CODE = "482917"
state = {}

def reset():
    now = int(time.time())
    state.update(board=True, displays=[
        {"id": "d1", "kind": "tv", "pairedAt": now - 900000, "seenAt": now - 40},
        {"id": "d2", "kind": "tablet", "pairedAt": now - 900000, "seenAt": now - 200000}])

def account():
    return {"signedIn": True, "id": "u1", "providers": ["google", "apple"], "access": True, "free": True, "subscriptions": [],
            "identities": [{"provider": "google", "email": "rider@example.com"}], **({"board": True} if state["board"] else {})}

class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/reset": reset(); return self.reply(200, {})
        if path == "/off": state["board"] = False; return self.reply(200, {})
        if path == "/none": state["displays"] = []; return self.reply(200, {})
        if path == "/api/account": return self.reply(200, account())
        if path == "/api/board/displays": return self.reply(200, {"displays": state["displays"], "most": 5})
        self.reply(404, {})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        now = int(time.time())
        if self.path == "/api/pass": return self.reply(200, {"pass": "picture", "expiresAt": now + 3600})
        if self.path == "/api/board/find":
            return self.reply(200, {"id": "new", "kind": "tv", "startedAt": now - 35}) if body.get("code") == CODE else self.reply(404, {})
        if self.path == "/api/board/confirm":
            state["displays"] = [{"id": "new", "kind": "tv", "pairedAt": now, "seenAt": now}] + state["displays"]
            return self.reply(200, {"confirmed": True})
        if self.path == "/api/board/remove":
            state["displays"] = [d for d in state["displays"] if d["id"] != body.get("id")]
            return self.reply(200, {"removed": True})
        self.reply(404, {})

    def log_message(self, *a): pass

reset()
ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
