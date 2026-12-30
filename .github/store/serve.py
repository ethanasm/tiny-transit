"""The website's files, and the All SF feed played back from the recorded weekday morning.

Outside the Lock Screen test the feed stands still at second 280 of the recording, moved to 9:41.
With the Mac's clock set near then, it plays on from there.
"""
import json
import sys
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

PICTURE = 1798566060
SECOND = 280
root = sys.argv[1]
recording = json.load(open(f'{root}/demo/sf.json'))
BY = PICTURE - SECOND - recording['recordedAt']


def moved(value):
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value + BY if value > 1e9 else value
    if isinstance(value, list):
        return [moved(v) for v in value]
    if isinstance(value, dict):
        return {k: moved(v) for k, v in value.items()}
    return value


def feed():
    away = time.time() - PICTURE
    second = min(355, max(0, SECOND + (away if abs(away) < 3600 else 0)))
    vehicles, upcoming = {}, []
    for frame in recording['frames']:
        if frame['at'] > second:
            break
        for gone in frame['gone']:
            vehicles.pop(gone, None)
        for vehicle in frame['changed']:
            vehicles[vehicle['id']] = vehicle
        upcoming = frame['upcoming']
    now = PICTURE - SECOND + second
    # The recording has one Caltrain. These are examples of its three services.
    trains = [
        {'id': f'caltrain:{service}', 'destination': 'San Francisco', 'line': 'Caltrain', 'direction': 0, 'service': service,
         'x': x, 'y': y, 'angle': angle, 'time': now - 5}
        for service, x, y, angle in [('Local', 1048.757, 554.851, 305), ('Express', 1073.08, 678.6, 8), ('Limited', 1053.79, 802.24, 8)]
    ]
    return {'vehicles': [moved(v) for v in vehicles.values() if v['line'] != 'Caltrain'] + trains, 'upcoming': moved(upcoming)}


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith('/api/sf-vehicles'):
            body = json.dumps(feed()).encode()
            self.send_response(200)
            self.send_header('content-type', 'application/json')
            self.send_header('content-length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            super().do_GET()


ThreadingHTTPServer(('127.0.0.1', 8790), partial(Handler, directory=root)).serve_forever()
