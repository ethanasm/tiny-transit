# Downtown geometry study

This directory is an independent localhost viewer. Neither the app build nor
the service worker imports these modules or includes generated files. Run
the following from the repository root with Node 26 and Python 3.12.

```sh
npm ci
cd art/sf3d
npm ci
python3 -m venv .venv.local
. .venv.local/bin/activate
python -m pip install -r requirements.txt
python compile.py
python -m unittest -v
npm test
npm start
```

Open [the study](http://127.0.0.1:5174/). Run `node verify.mjs` in a
second shell in this directory with Playwright Chromium installed. Set
`CHROMIUM` to use a system Chromium executable. Set `CAPTURES` to an
output directory outside the checkout for screenshots. These checks
only use loopback. Stop the local server to roll back. The regular
`npm run dev` from the repository root still serves the original map.

## Controls

Drag to pan, use the wheel, pinch or +/− to zoom, and twist or use
left/right to orbit. Up/down adjust tilt. Home or N ↑ fits the entire
slice, north up. Find a station or vehicle with the native picker,
which also supports type-ahead. Select a badge and choose Follow.
A manual gesture interrupts tracking. The selection survives a reset.

Manual starts directly overhead. Gentle adds up to 28 degrees of tilt
between 2× and 8× unless overridden. Reduced motion starts paused and
disables follow and automatic tilt. The separate Reference camera uses
a vertical field of view of 46.5°, eye (2490, 2245, 605), target
(1825, 1815, 40). Use [1920 × 1080](http://127.0.0.1:5174/?reference&clean)
for the unlabelled comparison. The comparison includes only this finite
slice. Reset after inspecting it.

## Inputs and limits

- Simulation uses rigid proxies at 6 m/s, stopping at the slice edge.
  Watch the 14 turn from Steuart onto Mission, the N dive at the
  Embarcadero portal and the F take Don Chee Way, Steuart and Market.
  It is a geometry exercise. No arrivals or stop calls are inferred.
- Crossing or [Fourth and Market](http://127.0.0.1:5174/?mode=crossing)
  pauses simulated F, N, Yellow and T vehicles together. In the flat view, look for the F diamond,
  Metro circles and BART square. Tap the linework
  or press Enter on its badge and choose a line, direction and level.
  The dashed traces highlight the selected underground alignment.
- Recording places one checked-in observation on compatible line and
  direction shapes, rejecting offsets over 25 m. The timestamp is UTC.
  A tilde marks estimates. Dashed outlines indicate an underground or
  portal location. Some markers are suppressed for space. The picker
  lists all displayed services and stop groups.
- `?mode=snapshot` reads the existing same-origin corridor snapshot
  only when explicitly selected. It requires a separately authorized
  development host serving that endpoint. The default Python server
  has no API and returns 404. Permission failures stop polling. There
  is no credentials UI, proxy, production connection or fixture fallback.
- `?mode=bare` omits background buildings and fleet.
  `?mode=dense` adds 48 simulated bodies, 975 instanced canopy proxies
  and a generated test texture.
  `?mode=incoming` also processes the same recording every 15 seconds
  without changing its observation time or showing it as live.
  `?mode=soak` uses that load for repeated tests. Append `&economy` to
  compare 60% drawing-buffer resolution with full-resolution controls.
  No production artwork, shadows, fog or citywide streaming is included.

## Coordinate and data contract

Use the survey grid from [city_data.py](../pilot/city_data.py) directly.
Latitude and longitude are WGS84 degrees. Ground coordinates in metres
are east = (longitude + 122.416318) × 111320 × cos(37.777502°),
north = (latitude − 37.777502) × 110540. The inverse divides by the
corresponding scale and adds the origin. This local linear approximation
has scale error relative to ellipsoidal distance. The vertical axis is
up, with local water set to zero. Ground uses the existing sampled
elevations, clamped to at least one metre on land. This is a rendering
datum without survey-grade vertical control. Bearings are clockwise
from true north. Route distance is horizontal polyline arclength.
Metro, BART and Central Subway use relative drawing planes at −4, −10
and −16, with a 150 m illustrative transition near the N portal. These
represent local ordering only. Actual tunnel depths and grades are unknown.
The overhead view reduces vertical relief for readability.

The compiler clips the ground survey against a 40 m grid and combines
street widths, lidar footprints and the original corridor GTFS shapes.
It retains simplified podium and tower masses, replacing three survey
groups with landmark proxies. Base geometry loads first. Buildings and optional
canopies load separately. A missing building file leaves routes usable.
To check reproducibility use `python compile.py --out /path/to/empty-directory`
twice and compare directories. The manifest includes source commit dates,
feed versions, input and output SHA-256 hashes, counts and bounds. Restore
pinned inputs if compilation fails. Generated files stay local.

See [source notices and provider terms](../../NOTICE.md) for DataSF,
USGS, the terrain grid, © OpenStreetMap contributors, 511.org and BART.
Use only under the applicable terms. Do not redistribute generated data.
