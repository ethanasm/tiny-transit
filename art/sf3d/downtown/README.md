# Downtown development map

This is a standalone development entry for the Tiny Transit web workspace. It builds on the pinned 72c3bc18 pilot. The normal Vite root, production entry, access checks, service worker, native app and deployment are unchanged.

## Build and run

Install the repository dependencies using npm ci at the root and again in art/sf3d. Use Node 24 and Python 3.12 with the sf3d requirements and qrcode 8.2 for the private kit. Set BRAIN to a checkout containing the coordinator’s tt-0637 archive at a3baed21, the accepted fleet v3 catalog, and the blocks-v1 source and archive at 69d2409a with the c122662 approved neighborhood archive. From art/sf3d/downtown run

```sh
python build.py "$BRAIN"
python kit.py ../../../web/dev/downtown/map /tmp/Downtown.zip
(cd ../../../web && ../node_modules/.bin/vite --host 127.0.0.1 --port 5351 --strictPort)
```

Open /dev/downtown/ on that server. The standalone ZIP uses the same built map and the pilot’s read-only launcher. Use a clean output directory for each build. An optional second argument to build.py overrides the map directory for isolated builds. The manifest inside data/build.json records the revision, source digests, family dimensions, projections, asset files and coverage. The archive manifest separately pins every file served.

## Reversible entry

The development host calls mountDowntown(flat, options) with a full viewport flat map element. The returned cleanup function restores the same element. Startup timeout and context loss also restore it. The extracted kit has its own All SF fallback. No assets load from the normal app. Stop the launcher and remove the opt-in mount to roll back.

An optional outages array contains verified agency records keyed by numeric entrance node, agency (BART or SFMTA), verified true, status out, and finite asOf and expires epoch milliseconds. The same-origin parent passes them separately. Without current evidence the UI reports unknown. This is a display adapter only. The package contains no agency outage service, trip planner, live feed, or authorization changes.

## Station and rail behavior

The station and level own a fresh entrance control with stable node IDs. A late change from a retired picker cannot move the camera. Powell and Union Square share a passage. Selecting BART or Muni Metro focuses Powell, and Central Subway focuses Union Square. Station access returns to the current platform. Leaving the local section restores surface detail and annotations while retaining the selection for a return pan.

At close range the same representative N car moves between the section and surface passes. The bore and local building treatment fade over the final 24 metres at the portal. This is a visual transition on a schematic route. The recording does not establish the consist or exact track elevation.

The N reservation uses all eight corners of the instanced body bounds, including cab ends and roof equipment. It includes the badge leader before placing station text. A conflicting label moves to the nearest available side, holds that side through a small margin and yields if neither fits. The search picker remains available.

## Development materials

The build verifies the blocks-v1 assignment engine and archive and checks each additional PNG against the approved neighborhood archive. Use a Brain checkout at 69d2409a to reproduce the original source versions. The pilot solid IDs and the architecture assignment indices are distinct. A unique footprint match at intersection over union of at least 0.90 permits a style assignment. IDs, overlap, rule and fallback flags are in the generated manifest. These are visual treatments, with no claim about actual cladding.

Six additional PNGs cover brick and loft walls, paired masks and two roofs. The renderer downsamples all eleven source images into one seven-layer 256 px RGBA array on approach. Each wall mask uses the matching alpha channel. A single lookup supplies the batched material. The CPU backing persists for reload. The GPU array retires after 650 ms at overview. Reducing the working resolution trades fine surface detail for lower memory and sampling cost. The source PNGs are unchanged. Missing optional files retain the five-file Downtown sample. The standalone fleet and environment packs have no runtime import here.

## Check

Serve the packaged version on loopback with python3 launch.py --local --no-open and put the printed URL, including its trailing slash, in URL. Keep Vite running for the host test. From a fresh captures directory set SRC to art/sf3d/downtown and MAP to the extracted Downtown/web folder, both absolute. Run serially with Playwright and Chromium installed.

```sh
export URL CHROMIUM=/usr/bin/chromium
node "$SRC/tests.mjs" "$MAP"
node "$SRC/verify.cjs"
node "$SRC/regression.cjs"
node "$SRC/readability.cjs"
HOST_URL=http://127.0.0.1:5351/dev/downtown/ node "$SRC/stress.cjs"
node "$SRC/profile.cjs"
```

The regression checks include paused rendering, delayed picker events in both directions, natural expiry, rotation, reduced motion, pan recovery, active Follow and precisely sampled day and dusk reversals at the N portal. Browser touch and keyboard actions use Playwright. Native iOS picker behavior remains unmeasured.

The profiler attaches only on loopback with qa=1. No benchmark controls are in the map. It stops playback for deterministic scheduling, samples empty callbacks, runs a loading sequence, compares closed/open/open/closed at matched camera and service times and reverses twice through disposal and reacquisition. The script reports callback intervals, CPU time issuing scene work, optional asynchronous disjoint timer queries, estimated missed 60 Hz slots, stalls at least 100 ms, logical allocations and model events. Unsupported GPU timing stays null. It cannot measure actual display drops, physical memory, thermal behavior or native device performance.

## Scope

The development build uses approved survey, transport and art inputs plus the coordinator’s section reference. It reuses the existing flat All SF art outside the detailed patch. Three replacements use the submitted anchors and preserve shared Salesforce tiers. Entrances and landings use the mapped geometry and 511 classifications. Open profiles follow directed route vertices. A selected train uses its own shape. The shared station illustration uses an outbound centerline for a single level at a time. Vertical separation, portal treatments and vehicles are representative.

The existing recorded Snapshot is the only playback source. GPS and estimates remain distinct. Ambiguous observations are suppressed. Positions advance only between matching forward stop forecasts within 180 seconds of a fix. Each run has one representative body, even if its car count is unknown. No consist generation, exact body-length claim or assertion of simultaneous trains. Mesh replacements from other art owners require accepted manifests before adoption.
