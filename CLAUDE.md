# Tiny Transit

A phone web page that shows Bay Area transit as an illustrated map with live
BART and Muni vehicles. Pick two places and it shows which vehicle to board.
The first version covers San Francisco's Market Street corridor.

## Layout

One repo for the web page, the Worker and the iPhone app. Worktrees go in
`.claude/worktrees/<name>` inside this repo, never as sibling folders under
`projects/`.

npm workspaces, TypeScript strict, Vitest.

- `shared/` the data contract (`src/contract.ts`), `project()` and pure logic used by both sides
- `worker/` Cloudflare Worker that polls 511 and BART and serves one corridor snapshot
- `web/` the canvas map page; map tiles, sprites, icons and the web app manifest under `web/public/`, the service worker in `web/pwa/`
- `tools/` build scripts (static corridor data from GTFS, lanes from OpenStreetMap in `tools/osm/`, sample fixtures)
- `art/` the offline pipeline that draws the map
- `ios/` the native iPhone app (SwiftUI, SpriteKit map, Live Activity); see `ios/README.md`

## Design and plan

They live in the brain vault, not here. Read them before changing behaviour,
and write new decisions back there.

- Hub: `brain/projects/tiny-transit/tiny-transit.md`
- Design and plan: `brain/projects/tiny-transit/plans/` (`2026-12-12-tiny-transit-design.md`, `2026-12-12-tiny-transit-plan.md`)

Paths are relative to the workspace root (`~/Developer/workspace`).

## Rules

- **The contract is frozen.** Do not edit `shared/src/contract.ts`. If a task
  needs it changed, stop and report the change you need.
- **The 511 token never leaves `worker/.dev.vars`.** That file is gitignored;
  `worker/.dev.vars.example` lists the variable with no value. Never commit
  the token, put it in a URL you print, or echo it in logs or output.
- **The map art is derived from Google Earth imagery.** Google's terms restrict
  publishing it; Ethan accepted that risk (see the brain decision note), so the
  page has no login. Keep "Google Earth" credit with the art.
- **Local image model runs happen one at a time, under the memory watchdog.**
  Never run two model processes at once, never lower the watchdog line, and
  pass `--mlx-cache-limit-gb 4` to mflux. Overlapping runs have crashed the Mac.
- **Deploys go through CI.** Ethan approved hosting on 2026-12-12: the
  `tiny-transit` Worker, its `TransitHub` Durable Object and the custom domain
  `tiny-transit.ethanasm.me`, deployed by `.github/workflows/deploy.yml` after CI
  passes on `main`. Any other Cloudflare resource (KV, D1, another domain,
  a workers.dev URL) still needs his say-so first.
- **The service worker never answers live data.** `web/pwa/sw.js` must leave
  `/api/snapshot` (and anything else under `/api/` except `/api/static`) to the
  network; `web/pwa/sw.test.ts` checks it.

## Commits and PRs

Conventional Commits, everywhere: commit subjects and PR titles.

- Form: `type(scope): summary`, imperative, lower case after the colon, no
  trailing period. Breaking changes add `!` before the colon.
- Types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`,
  `chore`, `revert`.
- Scopes (optional): `shared`, `worker`, `web`, `tools`, `art`, `ios`,
  `deps`, `deps-dev` (Dependabot uses the last two).
- PRs are squash-merged and the PR title becomes the commit on `main`, so the
  PR title is the one that must be right. The `Conventional PR title` check
  enforces it.

## Commands

```bash
npm ci
npm run typecheck     # shared, tools, web and worker
npm test              # Vitest, every workspace
npm run build:web     # Vite build of the page into web/dist
npm run e2e           # Playwright phone tests (starts its own dev server)
npm run dev           # the page; ?fixture=1 replays the recorded snapshot, ?fixture=sample the hand-placed one
npm run dev:worker    # wrangler dev; needs web/dist and worker/.dev.vars
npm run build:lanes   # shared/data/lanes.json from the cached Overpass response; see tools/osm/README.md
```

CI (`.github/workflows/ci.yml`) runs typecheck and test, the page build plus a
Worker `wrangler deploy --dry-run`, the phone tests, and actionlint, on every
PR and on pushes to `main`. Node 26 (`.nvmrc`). `.github/workflows/ios.yml`
builds and tests the iPhone app on a macOS runner when `ios/`, `shared/` or the
map art changes. When CI passes on `main`, `.github/workflows/deploy.yml`
deploys to https://tiny-transit.ethanasm.me with the `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` repo secrets.
