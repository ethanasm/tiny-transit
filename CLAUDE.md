# Tiny Market St

A phone web page that shows San Francisco's Market Street corridor as an
illustrated map with live BART and Muni vehicles. Pick two places and it shows
which vehicle to board.

## Layout

npm workspaces, TypeScript strict, Vitest.

- `shared/` the data contract (`src/contract.ts`), `project()` and pure logic used by both sides
- `worker/` Cloudflare Worker that polls 511 and BART and serves one corridor snapshot
- `web/` the canvas map page; map tiles and sprites under `web/public/`
- `tools/` build scripts (static corridor data from GTFS, sample fixtures)
- `art/` the offline pipeline that draws the map

## Design and plan

They live in the brain vault, not here. Read them before changing behaviour,
and write new decisions back there.

- Hub: `brain/projects/tiny-market-st/tiny-market-st.md`
- Design: `brain/projects/tiny-market-st/plans/2026-12-12-tiny-market-st-design.md`
- Plan: `brain/projects/tiny-market-st/plans/2026-12-12-tiny-market-st-plan.md`

Paths are relative to the workspace root (`~/Developer/workspace`).

## Rules

- **The contract is frozen.** Do not edit `shared/src/contract.ts`. If a task
  needs it changed, stop and report the change you need.
- **The 511 token never leaves `worker/.dev.vars`.** That file is gitignored;
  `worker/.dev.vars.example` lists the variable with no value. Never commit
  the token, put it in a URL you print, or echo it in logs or output.
- **The repo stays private.** The map art is derived from Google Earth imagery
  whose terms have not been checked.
- **Local image model runs happen one at a time, under the memory watchdog.**
  Never run two model processes at once, never lower the watchdog line, and
  pass `--mlx-cache-limit-gb 4` to mflux. Overlapping runs have crashed the Mac.
- No deploy workflow and no Cloudflare resources until Ethan says so.

## Commands

```bash
npm ci
npm run typecheck
npm test
```

CI runs the same three on every PR and on pushes to `main`. Node 26 (`.nvmrc`).
