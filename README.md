# Tiny Transit

[![Tiny Transit CI](https://github.com/ethanasm/tiny-transit/actions/workflows/ci.yml/badge.svg)](https://github.com/ethanasm/tiny-transit/actions/workflows/ci.yml)
[![Deploy](https://github.com/ethanasm/tiny-transit/actions/workflows/deploy.yml/badge.svg)](https://github.com/ethanasm/tiny-transit/actions/workflows/deploy.yml)

**Live: [tiny-transit.ethanasm.me](https://tiny-transit.ethanasm.me)**. Open it on a
phone and add it to the home screen to use it like an app.

Watch BART trains, Muni Metro trains, streetcars and buses move through an
illustrated map of San Francisco. Pick where you are and where you're going
to see the vehicle to board as it approaches your stop.

It starts with the Market Street corridor: Embarcadero to Castro on Muni
Metro, two stops past Van Ness on each Metro branch, the F line, the buses
that cross Market, and BART from Embarcadero to 16th St Mission. The rest of
the Bay Area comes later.

<img src="web/screenshots/phone-fixture.png" alt="The phone page: Powell to Embarcadero, with the N train selected on the map and the results sheet below: the corridor strip, filter chips, and each option's arrive time and minutes to board" width="260"> <img src="web/screenshots/phone-vehicle-card.png" alt="The vehicle card on the phone page: N Judah train 2112 to Embarcadero, your ride from Powell, live position, and its next stops at Powell, Montgomery and Embarcadero" width="260"> <img src="ios/screenshots/vehicle-card.png" alt="The vehicle card in the iPhone app: M Ocean View train 2159 to Balboa Park, your ride from Powell, live in the tunnel, its next stops scrolling above the Following button, with the train in view on the map above" width="260">

*The phone page's results sheet and the card you get by tapping a vehicle,
on the hand-placed sample data, and the same card in the iPhone app on a
recorded snapshot. These earlier screenshots show the placeholder artwork.*

## Status

| Piece | State |
|:------|:------|
| Transit data and Worker | Live on Cloudflare at tiny-transit.ethanasm.me. |
| Phone web page | Live: map, vehicles, trip picker, options. Installs to the home screen and opens offline-first. |
| Corridor map art | [LiDAR](art/pilot/CORRIDOR.md) in iOS Release. Web and iOS Debug also offer Classic. |
| Lane map for ambient cars | Built: lanes and signals from OpenStreetMap. |
| Motion engine, ambient cars | In progress. |
| iOS app (Swift, Live Activities) | In progress. |

## How it works

```
511 GTFS-RT (Muni)  ─┐                                  ┌─ phone web page (canvas)
BART trip updates   ─┼─> Cloudflare Worker + one ──────>┤
                     │   Durable Object                 └─ iOS app (SpriteKit, Live Activity)
static GTFS (build) ─┘   /api/static   /api/snapshot
```

- **One server piece.** A Worker with a single Durable Object polls the feeds
  only while someone is looking, and never more than 55 times an hour to 511
  (the limit is 60). Every visitor gets the same combined snapshot. The 511
  token stays on the server.
- **Honest freshness.** Muni positions are real GPS fixes, drawn as live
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
  They include BART's Fleet of the Future, the Muni LRV4, 40 ft buses and the
  F line's streetcars.

## Layout

| Path | What it holds |
|:-----|:--------------|
| `shared/` | The data contract (`src/contract.ts`), map projection, feed decoding, trip options, fixtures and built data (`data/static.json` corridor, `data/lanes.json` lanes and signals) |
| `worker/` | The Cloudflare Worker and its Durable Object |
| `web/` | The phone page (Vite, canvas), map tiles and sprites under `public/` |
| `tools/` | Build scripts: corridor data from GTFS, lanes from OpenStreetMap (`tools/osm/`), fixtures |
| `art/` | Vehicle sprites, the [LiDAR renderer](art/pilot/CORRIDOR.md) and the [Classic pipeline](art/README.md) |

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

- Muni real-time and schedules: data provided by [511.org](https://511.org).
- BART real-time and schedules: [BART developer feeds](https://www.bart.gov/schedules/developers).
- Streets, lanes and signals for the background traffic: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, ODbL.
- The [LiDAR illustration](NOTICE.md#lidar-map) uses USGS 3DEP, DataSF,
  NOAA National Geodetic Survey and USDA-FSA Aerial Photography Field Office data.
- [Classic](NOTICE.md#classic-map) derives from Google Earth imagery. iOS
  Release builds, including TestFlight and App Store archives, exclude Classic
  and its masks. Web and iOS Debug can switch between the two styles.

## License

© 2026 Ethan Smith. All rights reserved. The project's source and original
artwork are shared for reference. The public survey data, OpenStreetMap
data, transit feeds and Google Earth imagery retain their respective terms.
[`NOTICE.md`](NOTICE.md) lists the sources, credits and licenses. BART and Muni
are trademarks of their agencies. Tiny Transit is independent of both agencies.

Contributions: see [`CONTRIBUTING.md`](CONTRIBUTING.md). Security problems:
see [`SECURITY.md`](SECURITY.md).
