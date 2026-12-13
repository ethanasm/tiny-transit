# Tiny Market St

[![CI](https://github.com/ethanasm/tiny-market-st/actions/workflows/ci.yml/badge.svg)](https://github.com/ethanasm/tiny-market-st/actions/workflows/ci.yml)

An illustrated map of San Francisco's Market Street corridor with live BART
and Muni vehicles. Pick two places and it shows which vehicle to board.

- `shared/` data contract and pure logic, used by both sides
- `worker/` Cloudflare Worker that polls the transit feeds and serves one snapshot
- `web/` the phone map page
- `tools/` build scripts (static corridor data from GTFS, sample fixtures)
- `art/` the offline pipeline that draws the map

Design and plan live in the brain vault under `projects/tiny-market-st/plans/`.

## Development

Node 26 (see `.nvmrc`; `nvm use` picks it up).

```bash
npm ci              # install from the lockfile
npm run typecheck   # tsc, no emit
npm test            # vitest
```

The Worker reads its 511 token from `worker/.dev.vars` (gitignored). Copy
`worker/.dev.vars.example` and fill it in.
