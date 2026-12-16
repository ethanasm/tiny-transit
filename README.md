# Tiny Transit

[![Tiny Transit CI](https://github.com/ethanasm/tiny-transit/actions/workflows/ci.yml/badge.svg)](https://github.com/ethanasm/tiny-transit/actions/workflows/ci.yml)
[![Deploy](https://github.com/ethanasm/tiny-transit/actions/workflows/deploy.yml/badge.svg)](https://github.com/ethanasm/tiny-transit/actions/workflows/deploy.yml)

**Live: [tiny-transit.ethanasm.me](https://tiny-transit.ethanasm.me)**. Open it on a
phone and add it to the home screen to use it like an app.

Switch between two illustrated maps on the web and iPhone.

- **Market Street** opens on the Ferry Building to Castro corridor. Use
  the slider to move between stations, pick a trip, and follow a bus or train.
- **All SF** highlights Muni Metro, BART and Caltrain stations at city scale.
  Zoom in to see buses, route badges and arrows pointing in the direction
  of travel. Street-level views add thin red bus routes and names for
  cable car and streetcar stops. Tap a vehicle for its destination and
  report age, or tap a stop to see its lines. Fit shows the whole city.
  The trip planner remains in Market Street.
  Detailed neighborhood tiles load as you zoom in. A smaller map stays
  visible while they arrive. The iPhone app includes the smaller map
  for offline use.

<img src="web/screenshots/phone-fixture.png" alt="Trips from Powell to Embarcadero on mobile web" width="260"> <img src="web/screenshots/phone-vehicle-card.png" alt="Following an N Judah train on mobile web" width="260"> <img src="ios/screenshots/map-recorded.png" alt="The illustrated map in the iPhone app" width="260">

The web views use sample data. The iPhone view uses recorded transit data.

## Status

| Piece | State |
|:------|:------|
| Transit data and Worker | Live on Cloudflare at tiny-transit.ethanasm.me. |
| Phone web page | Live: map, vehicles, trip picker, options. Installs to the home screen and opens offline-first. |
| Corridor map art | [Illustrated map](art/pilot/CORRIDOR.md) on web and iPhone. |
| Lane map for ambient cars | Built: lanes and signals from OpenStreetMap. |
| Motion engine, ambient cars | In progress. |
| iOS app (Swift, Live Activities) | [Build instructions](ios/README.md) and [App Store release checklist](APP_STORE.md). |

## How it works

```
511 (Muni, Caltrain)─┐                                  ┌─ phone web page (canvas)
BART trip updates   ─┼─> Cloudflare Worker + one ──────>┤
                     │   Durable Object                 └─ iOS app (SpriteKit, Live Activity)
static GTFS (build) ─┘   /api/static   /api/snapshot
```

- **One server piece.** A Worker with a single Durable Object polls the feeds
  only while someone is looking. The corridor uses up to 55 requests per
  hour to 511. Both views share a rolling cap of 60. The token stays on the
  server. The city map uses `/api/sf-vehicles?buses=1` and the corridor uses
  `/api/snapshot`.
- **Honest freshness.** Muni and Caltrain positions are GPS fixes, drawn as live
  while under 3 minutes old and faded after. BART publishes no positions, so
  its trains are placed from trip updates and marked estimated.
- **Trips from real vehicles.** An option is shown only if a real trip in the
  feed serves both places in order, so the highlighted train is the one you
  would board.
- **Background traffic is decoration.** No live car data exists, so cars drive
  real lanes from OpenStreetMap, stop at timed signals and stay out of
  transit-only lanes. Signal timings are invented.
- **The LiDAR map** uses USGS elevation measurements for building shapes,
  DataSF streets and parcels for the blocks, and NOAA and USDA aerial surveys
  to guide planting and roof colors. The renderer draws landmarks including
  Salesforce Park, City Hall, the Bay Bridge and Oracle Park. See the
  [map guide](art/pilot/CORRIDOR.md) for the offline rebuild and source data.
- **Vehicles** are vector sprites drawn in code (`art/draw_vehicles.py`).
  They include BART's Fleet of the Future, the Muni LRV4, 40 ft buses,
  Powell-style cable cars, F streetcars and a Caltrain electric cab car.
  BART train lengths are illustrative. All SF animates movement between
  reports along route paths. A vehicle can pause while awaiting a new fix.

## Layout

| Path | What it holds |
|:-----|:--------------|
| `shared/` | The data contract (`src/contract.ts`), map projection, feed decoding, trip options, fixtures and built data (`data/static.json` corridor, `data/lanes.json` lanes and signals) |
| `worker/` | The Cloudflare Worker and its Durable Object |
| `web/` | The phone page (Vite, canvas), map tiles and sprites under `public/` |
| `tools/` | Build scripts: corridor data from GTFS, lanes from OpenStreetMap (`tools/osm/`), fixtures |
| `art/` | Vehicle sprites and the [LiDAR renderer](art/pilot/CORRIDOR.md) |

## Development

Node 26 (`.nvmrc`; `nvm use` picks it up).

```bash
npm ci
npm run dev           # the page; add ?fixture=1 for recorded real data, ?fixture=sample for the hand-placed sample
npm test              # Vitest, every workspace
npm run typecheck     # shared, tools, web and worker
npm run build:web     # page build into web/dist
npm run e2e           # Playwright mobile tests
npm run dev:worker    # the Worker locally; needs web/dist and a 511 token
npm run build:static  # rebuild shared/data/static.json from the Muni and BART GTFS zips
npm run build:lanes   # rebuild shared/data/lanes.json from the cached OpenStreetMap response
```

For the Worker, copy `worker/.dev.vars.example` to `worker/.dev.vars` and add
a 511.org API token. That file is gitignored; never commit the token.

Commits and PR titles follow [Conventional Commits](https://www.conventionalcommits.org/)
(`feat(web): ...`, `fix(worker): ...`); CI checks PR titles. PRs are
squash-merged.

## Deploy

The Worker serves both the API and the built page, on the custom domain
`tiny-transit.ethanasm.me` (the `ethanasm.me` zone is on Cloudflare). After CI
passes on a push to `main`, `.github/workflows/deploy.yml` builds the page and
runs `wrangler deploy`. It can also be run by hand from the Actions tab.

One-time setup, already done:

- **511 token**: a Worker secret, set with `npx wrangler secret put API_511_TOKEN -c worker/wrangler.jsonc`.
- **`CLOUDFLARE_API_TOKEN`** repo secret: a Cloudflare API token made from the
  *Edit Cloudflare Workers* template plus Zone > *DNS* > Edit, limited to Ethan's
  account and the `ethanasm.me` zone. The custom domain makes its own DNS
  record and certificate; if a deploy fails on the certificate, add Zone >
  *SSL and Certificates* > Edit.
- **`CLOUDFLARE_ACCOUNT_ID`** repo secret: the account the Worker lives in.

Deploying by hand works too: `npm run build:web && npx wrangler deploy -c worker/wrangler.jsonc`.

### The installed app

`web/public/manifest.webmanifest` and the icons in `web/public/icons/` (drawn
from `tools/icons/icon.svg`; rerender with `npx tsx tools/icons/render-icons.ts`)
make the page installable. A service worker, built into `dist/sw.js` by
`web/pwa/plugin.ts`, caches the page, scripts, sprites and icons at install
and map tiles as they load, so the app opens at once. It never answers
`/api/snapshot`: live positions always come from the network. Production
builds only; the dev server runs without it.

## Data and credits

- Muni and Caltrain real-time and schedules: data provided by [511.org](https://511.org).
- BART real-time and schedules: [BART developer feeds](https://www.bart.gov/schedules/developers).
- Streets, lanes and signals for the background traffic: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, ODbL.
- The [LiDAR illustration](NOTICE.md#lidar-map) uses USGS 3DEP, DataSF,
  NOAA National Geodetic Survey and USDA-FSA Aerial Photography Field Office data.
- [All SF](art/sf/README.md) uses [open elevation, street, building and water
  data](NOTICE.md#all-sf). City artwork loads on demand in the browser.

[Support](https://tiny-transit.ethanasm.me/support) · [Privacy](https://tiny-transit.ethanasm.me/privacy)

## License

Copyright © 2026 Ethan Smith. The original code, documentation and artwork
are available under the [MIT License](LICENSE). [Third-party notices](NOTICE.md)
cover the survey data, OpenStreetMap data, transit feeds and trademarks.
Tiny Transit is independent of the transit agencies.

Contributions: see [`CONTRIBUTING.md`](CONTRIBUTING.md). Security problems:
see [`SECURITY.md`](SECURITY.md).
