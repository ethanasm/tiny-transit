# Tiny Market St

An illustrated map of San Francisco's Market Street corridor with live BART
and Muni vehicles. Pick two places and it shows which vehicle to board.

- `shared/` data contract and pure logic, used by both sides
- `worker/` Cloudflare Worker that polls the transit feeds and serves one snapshot
- `web/` the phone map page
- `tools/` build scripts (static corridor data from GTFS, sample fixtures)
- `art/` the offline pipeline that draws the map

Design and plan live in the brain vault under `projects/tiny-market-st/plans/`.

```bash
npm install
npm test
```
