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
- `docs/` release documents: `APP_STORE.md`, the App Store release checklist and store listing
- `scripts/` repo scripts: `bump-mobile-version.mjs`, the iPhone app's version bump (tests in `scripts/__tests__/`)

## Design and plan

The design, plan and decision log are kept outside this repository, in the
maintainer's notes. If your workspace has them (its own CLAUDE.md says
where), read them before changing behaviour and write new decisions back
there, not into this repo.

## Rules

- **The contract is frozen.** Do not edit `shared/src/contract.ts`. If a task
  needs it changed, stop and report the change you need.
- **The 511 token never leaves `worker/.dev.vars`.** That file is gitignored;
  `worker/.dev.vars.example` lists the variable with no value. Never commit
  the token, put it in a URL you print, or echo it in logs or output.
- **Use the illustrated map in `web/public/lidar/` across all builds.** Keep
  the source credits with the map. Ask before adding third-party imagery or
  data and document its source and terms in `NOTICE.md`.
- **Deploys go through CI.** The `tiny-transit` Worker, its `TransitHub`
  Durable Object and the custom domain `tiny-transit.ethanasm.me` are deployed
  by `.github/workflows/deploy.yml` after CI passes on `main`. Any other
  Cloudflare resource (KV, D1, R2, another domain, a workers.dev URL) needs the
  maintainer's approval first.
- **Secrets stay away from pull requests.** The repo is public, so anyone can
  open a PR from a fork. Workflows that use secrets (`deploy.yml`,
  `testflight.yml`) run only from CI passing on a push to `main` in this
  repository, or by hand; they check the `workflow_run` event, branch and head
  repository. Never check out or run PR code under `pull_request_target`, and
  keep each workflow's `permissions` minimal.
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
- **Every PR that changes anything a person can see has before and after
  screenshots in its description.** That covers the page, the iPhone app, the
  map art, vehicle placement or motion, icons, and data that moves something on
  the map. Take both from the same view with the same crop: `main` for before,
  the branch for after. Phone width (390x844) at least, plus desktop if the
  layout differs, plus the iPhone app if `ios/` changed. Use `?fixture=1` (or
  `?fixture=sample`) when live data has nothing to show, and say which you used.
  Keep all review images on the shared `pr-screenshots` branch in a folder
  named for the PR number. Embed the before and after images in the PR body
  and verify that each link loads. Preserve other PRs’ folders when pushing.
  For a PR from a fork, a maintainer copies the attached images into that
  folder and updates the links before merge. Keep the branch and images
  after merging so the comparisons still work.
  A PR with no visible change says "No visible change" under
  Before and after. A PR without either isn't ready to merge.
- **PR descriptions follow `.github/pull_request_template.md`**, which is shared
  with tiny-transit, showbook and vacation-price-tracker (change it in all three
  together). Fill in every section, including Decisions: what the user decided
  and what the agent decided. `gh pr create --body`, the API and the GitHub MCP
  tool all skip the template, so write those sections yourself.
- **Review gate before merging.** Have an independent GPT-6.2 Sol subagent
  that did not author the changes review the diff for correctness, scope,
  missing cases, regressions, tests, performance and security. The reviewer
  posts a `## Peer review` comment with a verdict and the reviewed head SHA.
  Use P0, P1, P2 and P3 headings, with a file, line and recommended fix for
  each finding. Write "None" under empty headings.
- The main agent fixes accepted findings on the PR branch and pushes them.
  It posts a `## Review response` naming the head SHA and marking each finding
  Addressed with the fix commit or Rejected with a reason. A rejected P0 or
  P1 blocks the merge until Ethan agrees. Send revisions and any disputed
  findings back to the independent reviewer. Repeat until approved.
- Recheck the exact head and CI before merging. Any new push, including a
  CI fix, needs another review and response. When authorized to merge,
  use an admin squash merge of the approved head through the PR after
  checks pass. Pin the merge to the reviewed commit with
  `gh pr merge <number> --admin --squash --match-head-commit <approved-sha>`.
  Never push changes directly to `main`. These rules also apply
  to external PRs, where the main agent starts the review and responds.

## Commands

```bash
npm ci
npm run typecheck     # shared, tools, web and worker
npm test              # Vitest, every workspace
npm run build:web     # Vite build of the page into web/dist
npm run e2e           # Playwright mobile tests (starts its own dev server)
npm run dev           # the page; ?fixture=1 replays the recorded snapshot, ?fixture=sample the hand-placed one
npm run dev:worker    # wrangler dev; needs web/dist and worker/.dev.vars
npm run build:lanes   # shared/data/lanes.json from the cached Overpass response; see tools/osm/README.md
npm run build:caltrain # worker/src/caltrain-departures.json from Caltrain's current GTFS feed
npm run build:stations # shared/data/city-stations.json from market-stations.json, after editing it
npm run check:feeds   # compares the bundled schedules and stops with what the agencies publish now; see art/sf/README.md
```

CI (`.github/workflows/ci.yml`) runs typecheck and test, the page build plus a
Worker `wrangler deploy --dry-run`, the mobile tests (six shards, summed up by
one `Mobile E2E` check), and actionlint, on every PR and on pushes to `main`.
Node 26 (`.nvmrc`). `.github/workflows/ios.yml` builds and tests the iPhone app
on a macOS runner on PRs that change `ios/`, `shared/data/`, `shared/fixtures/`
or the map art, and on `main` every night or by hand, not after each merge.
When CI passes on `main`, `.github/workflows/deploy.yml`
deploys to https://tiny-transit.ethanasm.me with the `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` repo secrets.

## iPhone releases (TestFlight)

When CI passes on a push to `main` and what the app is built from (`ios/`,
`web/public/lidar/`, `web/public/sf/`, or the `shared/` files that
`ios/scripts/copy-bundle-data.sh` copies) has changed since the last
`mobile-v*` tag, `.github/workflows/testflight.yml`
bumps the version, archives the app and uploads it to TestFlight, where the
internal testers get it automatically. Run it by hand from the Actions tab
(`workflow_dispatch`, with a `bump` choice) to ship without a merge.

- **Version:** semver in `MARKETING_VERSION` in
  `ios/TinyTransit.xcodeproj/project.pbxproj`, the same in every build
  configuration. The workflow scans PR titles on `main` since the last
  `mobile-v*` tag: any `feat` or breaking `!` bumps minor, anything else
  patch. It commits `chore(ios): release vX.Y.Z [skip ci]` to `main` and tags
  `mobile-vX.Y.Z`. So the PR title's type decides the version: use `feat` for
  features. 0.x is the beta line and breaking changes bump minor; 1.0.0 is a
  hand edit of `MARKETING_VERSION`, which then ships as-is. Never bump the
  version in a PR otherwise. `scripts/bump-mobile-version.mjs` does the edit
  (`--print` shows the current version).
- **Build number:** 100 plus the workflow's run number, set at archive time.
  The committed `CURRENT_PROJECT_VERSION` stays 1; don't upload from Xcode by
  hand, or the build numbers will collide.
- **Secrets:** `ASC_API_KEY_P8`, `ASC_API_KEY_ID`, `ASC_API_KEY_ISSUER_ID`, an
  App Store Connect API key with the Admin role (cloud signing needs it).
- **Signing:** the archive is built unsigned and offline; only the export signs,
  with the cloud-managed Apple Distribution certificate. Never give the archive
  step `-allowProvisioningUpdates` or the API key: on a fresh runner that makes
  a new Apple Development certificate every run, until Apple's limit stops
  every archive. A manual run with `list_certificates` lists the team's
  certificates; `dry_run` signs without uploading, bumping or tagging. An
  unsigned archive has no entitlements, so a step after it signs the app ad hoc
  with `ios/TinyTransit.entitlements` and the widget with
  `ios/TinyTransitWidgets.entitlements`, and the export keeps those. After adding
  a capability, check the exported entitlements with a `dry_run` before relying
  on a release.
- `main` has a ruleset that requires a PR, so the release job pushes the bump
  and tag with a deploy key (the `RELEASE_DEPLOY_KEY` secret; deploy keys are
  on the ruleset's bypass list). `GITHUB_TOKEN` can't bypass it. `deploy.yml` ignores
  these bump commits when it checks that it is deploying the tip of `main`, or a
  commit on `main` that is newer than the live one.
