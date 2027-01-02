# Tiny Transit · playable downtown preview

Private development branch from 88143d9d. The original viewer entry and offline replay remain separate. No Worker, app import, live positions or network data providers. The package serves only static files. See USE.txt for the device path after independent review.

## Rebuild

Use a separate Tiny Transit worktree with the repository dependencies, Node 24 or newer, Python 3.12, the pinned sf3d requirements and qrcode 8.2. From art/sf3d run the following with BRAIN pointing to a Brain checkout containing the approved packages.

```sh
npm ci
python compile.py
OUT=$(mktemp -d)
python pilot/pack.py "$BRAIN" "$OUT/web"
python pilot/kit.py "$OUT/web" "$OUT/Downtown.zip"
unzip -q "$OUT/Downtown.zip" -d "$OUT"
python "$OUT/Downtown/launch.py" --local --no-open
```

Use the printed local URL including the trailing slash for the foreground browser checks. Use an empty output directory. Assets and screenshots stay outside the repo. Stop the server with Control-C.

```sh
python -m unittest -v test_compile
node --test transit.check.mjs surfaces.check.mjs
CHROMIUM=/usr/bin/chromium node pilot/verify.mjs "$URL" "$CAPTURES" all
```

The verifier uses only loopback. It exercises both viewport sizes, touch emulation, controls, matching camera and geometry, cancellation and a real download. It delays and rejects local responses to exercise proxy recovery. For fast preflight the export has one pair per light and 48 frames per trial. The visible Compare action runs three pairs per light, alternating order, 1,080 intervals each. Use a single active browser and fixed viewport. Scrolling, changing tabs, hiding the window or enabling Reduce Motion can interrupt a trial. Results mark incomplete attempts. Camera motion and playback pause on Reduce Motion changes and Follow remains unavailable until the preference clears.

## Scope and measurement

* One pinned service fix per vehicle supplies the initial position. The route and stop forecasts must agree on trip, vehicle, direction and line. Project onto the directed alignment. Reject stops farther than 35 m, non-forward segments and implied speeds above 35 m/s. Interpolate only up to the last valid arrival or departure. Held positions remain labeled on selection. The independent crossing callouts describe the four directed shapes at Fourth and Market, with illustrative relative depth. They do not assert simultaneous vehicle arrivals or surveyed tunnel heights.
* The same 534 building proxies and seven restored shared Salesforce tiers, 975 tree proxies, terrain, tracks and two standalone landmarks are used across arms. A07 and A10 remain generic. A01 and A02 retain the submitted nominal base elevations. Test the exact GLB against the catalog count and use one decode slot. Dispose superseded reads or decodes. Keep a visible proxy while unavailable. After 650 ms outside demand, dispose and wait for GPU work completion before reupload. The driver can still retain storage. Loading and retirement probes precede timed pairs. Reserve both loaded models across those pairs to avoid network timing changing the geometry.
* Simple and Textured vary the neighborhood façade and roof treatment. Landmark geometry and finishes, lighting, vehicle sampling, window size and camera follow the same path. A single mask-packed three-layer array supports switching light without reconstructing the map. Raw rows, deterministic path, service IDs, logical WebGL allocations, estimated mip and staging bytes, timing by phase, stalls of at least 100 ms and return to flat are in the local export. GPU process memory, driver padding, physical retirement, and system-wide memory remain unknown. Renderer identity alone cannot verify acceleration.
* The packaged Mac launcher needs Python 3.9 or newer. It checks file digests before serving. By default it also serves the map on a private en0 or en1 address for a phone on the same trusted Wi-Fi. Only localhost can read the pairing QR. There is no result receiver. Use --local to serve loopback only. Closing the preview and stopping the server leaves the baseline untouched.
