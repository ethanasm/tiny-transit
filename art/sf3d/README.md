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
npm run offline
python -m unittest -v
npm test
npm start
```

Open [the study](http://127.0.0.1:5174/). Run `node verify.mjs`,
`node stability.mjs` and `node touch.mjs` in a second shell here with
Playwright Chromium installed. Set
`CHROMIUM` to use a system Chromium executable. Set `CAPTURES` to an
output directory outside the checkout for screenshots. These checks
only use loopback. Stop the local server to roll back. The regular
`npm run dev` from the repository root still serves the original map.

## Offline entry

Build the private `data/offline.html` on this machine before disconnecting.
The offline command uses esbuild from the root install and checks generated
files against their manifest. Open the file in a WebGL 2 browser that allows
local HTML. It includes the simulation and recording and disables snapshot
requests. When back online with the study server running, choose **Open
localhost** to start a new session. The indicator reflects browser network
state, which cannot guarantee server availability. Rebuild after editing
the viewer or recompiling the data. Keep the file local.

A brand-new HTTP visit with no connection to the server still fails in the
browser. The study installs no service worker or persistent cache. The
automated test checks this failure, loads the bundled bytes into an empty
offline page, checks for zero requests and exercises the return link.

## Controls

Drag to pan, use the wheel, pinch or +/− to zoom, and twist or use
left/right to orbit. Home or N ↑ fits the entire
slice, north up. Find a station or vehicle with the native picker,
which also supports type-ahead. Select a badge and choose Follow.
A manual gesture interrupts tracking. The selection survives a reset.
A pinch may start on the map, on a station or vehicle label, or across
both layers. The map keeps the gesture when the labels refresh. A single
tap activates a label. Dragging, pinching or cancelling does not select
a new target. `node touch.mjs` checks these paths at 390 × 844 and
1024 × 768 with ordinary and reduced motion.

Wheel, pinch, pan and orbit use the terrain under the pointer or gesture
midpoint. Input checks the relevant 40 m terrain cells once, with a
sea-level fallback on water or beyond the slice. At the center of a stop
or landmark label, the camera uses its surveyed elevation and retains the
subpixel offset of the rounded label. Buildings and vehicles do not define
the ground. The same point is reprojected as the vertical scale changes.
`node stability.mjs` measures drift at Market & 3rd and the Ferry Building
and checks an off-center pinch at both widths and motion settings.

The camera stays overhead until about 2×. Tilt follows log zoom directly,
using 46° × smoothstep(0.215, 0.98, log(zoom) / log(24)). Reversing the
gesture retraces the same curve. Releasing it adds no animation. Reduced
motion starts paused and disables follow and automatic tilt. Turning it
on during Follow stops tracking and pauses the simulation while keeping
the selection. Play can resume the simulation with the camera still flat.
Turning reduced motion off does not restart playback or tracking. The
viewer checks the preference on frames as well as on change events.

For lab comparisons, try `?curve=gentle` (28° peak) or `?lab` (tilt slider and
up/down arrows). The separate Reference camera uses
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
  Follow the N in Simulation to inspect the transition. Its line runs
  solid on the surface, with short dashes through the portal and longer
  dashes in the subway. The picker, badge name, tooltip and selected
  readout change together at each boundary. The dense simulation
  includes the reverse direction.
- Recording places one checked-in observation on compatible line and
  direction shapes, rejecting offsets over 25 m. The timestamp is UTC.
  A tilde marks estimates. Dashed outlines indicate an underground or
  portal location. Some markers are suppressed for space. The picker
  lists all displayed services and stop groups.
- `?mode=snapshot` reads the existing same-origin corridor snapshot
  only when explicitly selected. It requires a separately authorized
  development host serving that endpoint. The default Python server
  has no API and returns 404. Permission failures stop polling. The first
  matched fix per vehicle and timestamp wins. Duplicate fixes cannot
  recover a stale position. Contact loss stops follow until a fresh fix
  arrives and the rider opts back in. There
  is no credentials UI, proxy, production connection or fixture fallback.
- `?mode=bare` omits background buildings and fleet.
  `?mode=dense` adds 48 simulated bodies, 975 instanced canopy proxies
  and a generated test texture.
  `?mode=incoming` also processes the same recording every 15 seconds
  without changing its observation time or showing it as live.
  `?mode=soak` uses that load for repeated tests. Append `&economy` to
  compare 60% drawing-buffer resolution with full-resolution controls.
  No production artwork, shadows, fog or citywide streaming is included.

Close detail enters at 4.4× and exits at 3.6×. Between those scales
the previous state holds. Outside close range at zero tilt a 1536 × 1536
texture holds the static overview. Layer changes and graphics recovery
invalidate it. Vehicles and labels render separately.

Ground and road triangles use 420 m cells. Buildings and trees use 210 m
cells. A tilted camera also checks each building's three-dimensional bounds
in survey coordinates, accounting for the current height scale. If the
whole building is outside the view, its triangles are omitted from that
cell's draw list. The list changes only when visibility changes. The same
test applies during gestures, Follow and rest. A flat camera restores all
roofs for the overview cache. This leaves route resolution, foreground
occlusion and the shape of visible buildings unchanged.

In close range, canopy instances and tilted facade textures load
within 420 m of focus and stay active to 510 m. During manipulation only
new admissions wait until 200 ms after the last input. Follow alone does
not extend the wait. The camera
matrix is shared by traces and pins. Only segments wholly beyond a common
screen edge are culled in 2D. Badge leaders have their own drawing surface
so they can move without repainting a stationary route.

For local comparison, append `&detail=always` to `?mode=dense` to admit
new cells immediately during a gesture. Append `&profile` to expose
`lab.stats()` counts and CPU timings in milliseconds for trace drawing,
label placement and render submission. These timers exclude asynchronous
GPU work. Profile with a single active browser and no concurrent builds.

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
At Steuart the F uses the directed tracks from the repository's
[OpenStreetMap cache](../../tools/osm/cache/routes.json), ways
[160305461](https://www.openstreetmap.org/way/160305461) outbound and
[331003151](https://www.openstreetmap.org/way/331003151) inbound, joined
back to the GTFS shapes. The rigid 17 m car faces along an 8.5 m chord.
The clearance test checks the modeled body at intervals up to 0.5 m.
Map accuracy and real track clearance remain unverified.

The compiler drops whole lidar proxies without full terrain support,
including groups 53603 and 53732 at the waterfront. Their footprints
extend beyond the input shoreline. The sources do not establish pier
support there. The manifest lists each omission. The compiler otherwise
retains simplified podium and tower masses, replacing three survey
groups with landmark proxies. Base geometry loads first. Buildings and optional
canopies load separately. A missing building file leaves routes usable.
To check reproducibility use `python compile.py --out /path/to/empty-directory`
twice and compare directories. The manifest includes source commit dates,
feed versions, input and output SHA-256 hashes, counts and bounds. Restore
pinned inputs if compilation fails. Generated files stay local.

See [source notices and provider terms](../../NOTICE.md) for DataSF,
USGS, the terrain grid, © OpenStreetMap contributors, 511.org and BART.
Use only under the applicable terms. Do not redistribute generated data.

## Isolated material comparison

Only this study branch supports the sample. Start with the normal local build above.
With the approved manifest alongside its original relative PNG paths, run

```sh
python import-material.py /path/to/material-sample-v1.json
node --test surfaces.check.mjs
npm start
```

Only the five manifest files with matching SHA-256 hashes are staged under
ignored local data. Do not publish them. The regular viewer and offline entry
need none of these files. In a new terminal in this directory use

```sh
CAPTURES=/tmp/material-check node compare.mjs
STILLS=1 CAPTURES=/tmp/material-check node compare.mjs
CAPTURES=/tmp/material-check node residency.mjs
```

Optionally set CHROMIUM to the executable and STUDY_PORT to the loopback port.
For manual inspection, open
[proxy](http://127.0.0.1:5174/?mode=incoming&surface=proxy&profile&detail=always)
and [close only](http://127.0.0.1:5174/?mode=incoming&surface=local&profile&detail=always).
Append `&light=dusk` to both for matched lower light. The replay additionally
sets `step` to drive the same 18 simulation seconds in each arm, including
recorded refresh, zoom-driven tilt, turns and both Follow interruption directions.
It compares camera, draw lists and badge counts for each step. The local
diagnostic uses 120 callbacks per arm. Set STEPS=1080 for a 60 Hz simulation.
Elapsed wall time varies. The separate stills path preserves a matching fleet
between arms and probes a reversible 2 cm camera shift. Keep both windows
visible when running manual tests. Never treat software rasterization as
evidence of accelerated or physical phone performance.

The comparison selector is available only with the local incoming simulation.
The default without a selection remains the existing proxy. The following values
of `surface` select the study conditions.

| Value | Treatment |
| --- | --- |
| proxy | Original single 16 px procedural tile |
| sample | Five-file source comparison with the original shader and up to 4× anisotropy |
| sun | Same projection and filtering, omit masks and lighting code in daylight |
| linear | Same as sun with trilinear filtering and no anisotropy |
| fast | One texture array over the original detail radius and fade |
| local | Array restricted to close walls with a distance and zoom fade |

The 390 px daylight trace includes all six conditions. Other pairs compare
proxy, fast and local in matched light and size. Do not compare aggregate
timings across different machines. The script asserts phase, camera, badge,
ingestion, eligible tile and draw parity. The `shadedTiles` column counts
cells assigned a texture material before final frustum rejection. To compare
radius alone use zoom ≥8× where both fades are complete. For descent, inspect
`orbitDescent` (18× to 8×), `descent` (final Follow exit through recovery)
and its `pitchingDown` subset (final exit while tilt is positive).
Stills save the zoom sequence for proxy and local plus matched Follow and
close frames for fast. The test-only selector gives the direction more space.

Both array paths fetch three PNGs by day and add the two unchanged linear
mask PNGs at dusk. They convert sRGB colors to linear bytes at load and store
the masks in otherwise unused alpha bytes at runtime. They share a single
trilinear sample per shaded fragment. Day omits the window hash and emission.
Existing parcel IDs seed a small color adjustment. Local fades detail from
95 to 170 meters around focus and from 5.5× to 7.8× zoom. Distant cells keep
the same untextured Lambert geometry. Array storage is allocated on crossing
4×, remains resident through brief reversals, then releases after at least
650 ms continuously at 2× or below. A later visit reuploads from the retained
3 MiB CPU buffer. The residency check counts WebGL array writes and deletes,
tests the inbound text width, and saves the same frozen pose before and after
a short reversal and a longer overhead stay.

The controls retain the proxy UVs and Lambert shading. The sample rewrites
building UVs to whole bays on each wall, uses a level 4 m storey grid down
from each roof, and leaves short returns and the sloping base blank. The
14 m four-bay and 16 m eight-bay designs are nominal. Each wall distributes
rounding across its bays. Ground is sampled at most 2 m apart with 0.65 m of
clearance. This does not survey floor counts or reconstruct individual
facades. Roof coordinates use the 16 m survey grid. Sample textures fade in
from 4.4× to 6.4× on resident cells. Far overhead keeps the original flat
roof cache. The height and parcel-based material assignments are illustrative.
The original sample shader uses separate linear R8 masks, sRGB color, full mip chains and
up to 4× anisotropy. Occupancy is deterministic and fades at distance.
No material is assigned to custom landmarks or transit bodies.

The traces include callback intervals, browser heap when available, upload
submission time, counts and resource timing. Parallel bitmap decode times can
overlap and include scheduling. Mip sizes are estimates excluding alignment.
Browser callbacks do not measure display presentation or GPU execution time.
For rollback, close the local server and use the unchanged baseline branch.
