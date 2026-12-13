# Tiny Transit

[![Tiny Transit CI](https://github.com/ethanasm/tiny-transit/actions/workflows/ci.yml/badge.svg)](https://github.com/ethanasm/tiny-transit/actions/workflows/ci.yml)

A hand-illustrated, isometric map of San Francisco with every BART train,
Muni Metro train, streetcar and bus moving on it live. Pick where you are and
where you're going, and it shows the actual vehicle to board, rolling toward
your stop.

It starts with the Market Street corridor: Embarcadero to Castro on Muni
Metro, two stops past Van Ness on each Metro branch, the F line, the buses
that cross Market, and BART from Embarcadero to 16th St Mission. The rest of
the Bay Area comes later.

<img src="web/screenshots/phone-fixture.png" alt="The phone page: Powell to Embarcadero, with the N train selected on the map and the trip options below" width="300">

*The phone page on the hand-placed sample data, over the placeholder map
block. The full corridor art is being drawn now.*

## Status

| Piece | State |
|:------|:------|
| Transit data and Worker | Built, tested against live feeds locally. Not deployed. |
| Phone web page | Built: map, vehicles, trip picker, options. |
| Corridor map art | Being drawn (15 frames along Market); not in the repo yet. |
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
- **The art** is captured from a 45 degree aerial view, redrawn tile by tile
  by a local image model in one consistent style with empty streets, and
  stitched where neighbouring tiles agree. Vehicles are hand-drawn vector
  sprites in the same style: BART's Fleet of the Future, the Muni LRV4 (one
  car on the J, two elsewhere), 40 ft buses and the F line's streetcars.

## Layout

| Path | What it holds |
|:-----|:--------------|
| `shared/` | The data contract (`src/contract.ts`), map projection, feed decoding, trip options, fixtures and built data (`data/static.json` corridor, `data/lanes.json` lanes and signals) |
| `worker/` | The Cloudflare Worker and its Durable Object |
| `web/` | The phone page (Vite, canvas), map tiles and sprites under `public/` |
| `tools/` | Build scripts: corridor data from GTFS, lanes from OpenStreetMap (`tools/osm/`), fixtures |
| `art/` | Vehicle sprite drawing |

## Development

Node 26 (`.nvmrc`; `nvm use` picks it up).

```bash
npm ci
npm run dev           # the page; add ?fixture=1 for recorded real data, ?fixture=sample for the hand-placed sample
npm test              # Vitest, every workspace
npm run typecheck     # shared, tools, web and worker
npm run build:web     # page build into web/dist
npm run e2e           # Playwright phone tests
npm run dev:worker    # the Worker locally; needs web/dist and a 511 token
npm run build:static  # rebuild shared/data/static.json from the GTFS zips
npm run build:lanes   # rebuild shared/data/lanes.json from the cached OpenStreetMap response
```

For the Worker, copy `worker/.dev.vars.example` to `worker/.dev.vars` and add
a 511.org API token. That file is gitignored; never commit the token.

Commits and PR titles follow [Conventional Commits](https://www.conventionalcommits.org/)
(`feat(web): ...`, `fix(worker): ...`); CI checks PR titles. PRs are
squash-merged.

## Data and credits

- Muni real-time and schedules: [511.org](https://511.org/open-data) Open Data.
- BART real-time and schedules: [BART developer feeds](https://www.bart.gov/schedules/developers).
- Streets, lanes and signals for the background traffic: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, ODbL.
- Base imagery for the map art: Google Earth.
