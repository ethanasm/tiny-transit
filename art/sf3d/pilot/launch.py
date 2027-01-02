"""Serve only the packaged preview on localhost and an optional private LAN."""

import argparse
import hashlib
import ipaddress
import json
import mimetypes
import secrets
import subprocess
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

root = Path(__file__).resolve().parent


def wifi():
    for name in ("en0", "en1"):
        try:
            addr = subprocess.check_output(
                ["/usr/sbin/ipconfig", "getifaddr", name],
                stderr=subprocess.DEVNULL,
                text=True,
            ).strip()
            ip = ipaddress.IPv4Address(addr)
            if ip.is_private and not ip.is_loopback and not ip.is_link_local:
                return addr
        except (OSError, ValueError, subprocess.CalledProcessError):
            pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--local", action="store_true", help="Mac only")
    parser.add_argument("--no-open", action="store_true")
    args = parser.parse_args()
    public = {}
    for path, h in json.loads((root / "files.json").read_text()).items():
        data = (root / "web" / path).read_bytes()
        if hashlib.sha256(data).hexdigest() != h:
            raise SystemExit("Unpack a fresh copy. File changed: " + path)
        public[path] = data
    prefix = "/" + secrets.token_urlsafe(16) + "/"
    qr = None

    class Static(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            p = urlsplit(self.path).path
            if not p.startswith(prefix):
                return self.send_error(404)
            path = p[len(prefix) :] or "index.html"
            content = public.get(path)
            if path == "phone.svg" and self.client_address[0] == "127.0.0.1":
                content = qr
            if content is None:
                return self.send_error(404)
            self.send_response(200)
            self.send_header(
                "Content-Type",
                mimetypes.guess_type(path)[0] or "application/octet-stream",
            )
            self.send_header("Content-Length", str(len(content)))
            self.send_header(
                "Cache-Control",
                "no-cache" if path.endswith(".html") else "private, max-age=3600",
            )
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; img-src 'self' data: blob:; connect-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
            )
            self.end_headers()
            self.wfile.write(content)

    local = ThreadingHTTPServer(("127.0.0.1", 0), Static)
    url = "http://127.0.0.1:" + str(local.server_port) + prefix
    address = None if args.local else wifi()
    if address:
        try:
            remote = ThreadingHTTPServer((address, 0), Static)
            phone = "http://" + address + ":" + str(remote.server_port) + prefix
            sys.path.insert(0, str(root / "vendor"))
            import qrcode
            from qrcode.image.svg import SvgPathImage

            qr = qrcode.make(phone, image_factory=SvgPathImage).to_string()
            threading.Thread(target=remote.serve_forever, daemon=True).start()
            print(
                "iPhone on the same Wi-Fi · use Phone on the map or open",
                phone,
                flush=True,
            )
            url += "?mac=1"
        except (ImportError, OSError) as exc:
            print("Mac only.", exc)
    print("Downtown preview ·", url, flush=True)
    print("Keep this window open. Press Control-C to stop.", flush=True)
    if not args.no_open:
        webbrowser.open(url)
    try:
        local.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
