# Tiny Transit for iPhone

The native app: the same illustrated corridor map and trip options as the web page, drawn
with SpriteKit, plus a Live Activity on the Lock Screen and in the Dynamic Island for the
vehicle you are tracking. SwiftUI, iOS 27, Swift 6 with complete strict concurrency, Swift
Testing. Plain Xcode project, no generator.

## Layout

- `TinyTransit/Model/` Codable mirrors of `shared/src/contract.ts`
- `TinyTransit/Logic/` Swift ports of the shared and web logic: projection, trip options,
  freshness, vehicle placement, camera clamping, tile choice, train look and layout, and the
  planner from the web redesign (departures, places and search, result rows, the corridor strip,
  the following view, the Market Street slider and the sheet's snaps)
- `TinyTransit/Data/` the data client: `/api/static` once, `/api/snapshot` every 15 s while the
  app is active, the server clock, and fixture replay
- `TinyTransit/Map/` the SpriteKit scene and its SwiftUI wrapper
- `TinyTransit/UI/` the glass top bar, the planner sheet (departures, results, following view,
  vehicle card), the picker, the Market Street slider and corridor rail, and settings
- `TinyTransit/LiveActivity/` starting, updating and ending the Live Activity; `ActivityPush.swift`
  is the seam for APNs updates
- `Shared/` code compiled into both the app and the widget extension (activity attributes, line badge)
- `TinyTransitWidgets/` the widget extension with the Lock Screen and Dynamic Island views
- `TinyTransitTests/` unit tests; they read `shared/fixtures/` from the repo in place
- `screenshots/` the app on recorded fixture data in the iPhone 18 Pro simulator: departures
  (`map-recorded`), a trip's results, the following view in light and dark, and a vehicle's card.
  `xcrun simctl io screenshot` leaves out the Dynamic Island, so the two `dynamic-island-*` shots
  come from the Simulator window instead

## Build and test

Open `TinyTransit.xcodeproj` in Xcode 27 and run the `TinyTransit` scheme, or:

```bash
cd ios
xcodebuild test -project TinyTransit.xcodeproj -scheme TinyTransit \
  -destination 'platform=iOS Simulator,name=iPhone 18 Pro,OS=27.2'
```

A build phase copies `web/public/map/` and the fixtures from `shared/fixtures/` into the app
bundle, so the map art is never duplicated in git.

### Parity with the TypeScript

`npm run golden` writes `shared/fixtures/golden/*.json` from the TypeScript logic, and
`GoldenTests` and `PlannerGoldenTests` check the Swift ports against them to 1e-6. A Vitest test
fails when the golden files are stale, so rerun `npm run golden` after changing trip options,
vehicle info, projection, freshness, placement, or the planner code in `web/src/ui/`
(departures, places, results, strip, following, market).

### Layout on wide windows

The app runs in portrait and landscape. At 640 points wide and up (landscape, or the inner
screen of an iPhone Duo) or in a regular-width size class, the planner docks in a glass side
panel beside the map, as the page does at 960 px, and a vehicle's card floats over the map when
the map has room for it. The iPhone Duo simulator's folded screen is 466 by 678 points with its
sensor bar down the right edge, so the app lays out inside a wide trailing safe area there; its
inner screen is 669 by 951 points.

### Sprites

The vehicle sprites are PNG image sets in `Assets.xcassets/Sprites`, rendered from
`web/public/sprites/*.svg` at 3 px per sprite unit. After changing a sprite:

```bash
swift ios/scripts/render-sprites.swift
```

## Data sources

By default the app talks to the deployed Worker at https://tiny-transit.ethanasm.me. The gear
button opens settings for the server address (blank means the deployed Worker) and for fixture
data. On a phone, a saved `localhost` or `127.0.0.1` address also means the deployed Worker. Launch arguments
do the same (set them in the scheme or pass them to `simctl launch`):

| Argument | Effect |
|:--|:--|
| `-fixture recorded` | Replay the recorded corridor snapshot (like the page's `?fixture=1`) |
| `-fixture sample` | The hand-placed sample that lines up with the placeholder map |
| `-fixtureAt 120` | Start the replay this many seconds in |
| `-baseURL http://localhost:8787` | The dev Worker (`npm run dev:worker`) in the simulator; on a phone use the Mac's LAN address, such as `http://192.168.1.20:8787` |
| `-from powell -to embarcadero` | Preselect the trip; `-to` alone starts from the place in view. Without them the app opens on the last trip |

## Building for your iPhone

The project is signed by Ethan's team (`DEVELOPMENT_TEAM = RWT3WVHZ4F`) with automatic signing.

1. Xcode > Settings > Accounts: sign in with an Apple ID on that team.
2. Plug in the phone, enable Developer Mode on it when asked, choose it as the run destination and run.
3. Live data comes from the deployed Worker. To use a dev Worker instead, run `npm run dev:worker`
   on the Mac and set the server address in the app's settings to `http://<mac LAN address>:8787`.
   Or pick Recorded data.
4. The first time you track a trip, iOS asks whether to allow Live Activities from Tiny Transit.

Someone without access to that team picks their own team in each target's Signing &
Capabilities and changes the `me.ethanasm.tinytransit` bundle id prefix in every target.

## Releases and TestFlight

The App Store Connect record is "Tiny Transit: Live Metro Map", bundle id
`me.ethanasm.tinytransit`. Releases are automatic: when CI passes on a merge to `main` that
changed `ios/`, the map art or the bundled `shared/` data, `.github/workflows/testflight.yml`
picks the next version, archives the app and uploads it, and the internal testers' group gets it
by itself once App Store Connect has processed it. The Actions tab can also run the workflow by
hand, with a `bump` choice of auto, patch, minor or none.

### Versioning

The version is semver, `MARKETING_VERSION` in `TinyTransit.xcodeproj/project.pbxproj`, and the
app, the widget extension and the tests all carry the same value.

- The workflow reads the PR titles merged since the last `mobile-v*` tag. Any `feat`, or any
  breaking change (`!` before the colon), makes the next version a minor bump. Otherwise it is a
  patch bump. It commits the new version to `main` as `chore(ios): release vX.Y.Z [skip ci]` and
  tags that commit `mobile-vX.Y.Z`.
- 0.x is the beta line: breaking changes bump minor there too. 1.0.0, and any other jump, is a
  hand edit of `MARKETING_VERSION` in every configuration, and the merge that carries it ships
  that version as-is.
- `node scripts/bump-mobile-version.mjs --print` shows the version;
  `--type patch|minor|major [--floor X.Y.Z]` is what the workflow runs.

The build number (`CURRENT_PROJECT_VERSION`) is 100 plus the workflow's run number, passed to
`xcodebuild archive`, so every upload gets a higher one. The committed value stays 1. Build 1 of
0.1 was uploaded by hand from Xcode; further hand uploads would collide with the workflow's
numbers, so let the workflow do it.

`ITSAppUsesNonExemptEncryption` is `NO` in `TinyTransit/Info.plist`: the app only uses standard
HTTPS, so TestFlight doesn't ask the export-compliance question.

### One-time setup

Signing is Xcode's automatic signing with cloud-managed certificates (`ExportOptions.plist`),
so there are no certificates or profiles in the repo or the secrets. It needs an App Store
Connect API key with the **Admin** role:

1. App Store Connect > Users and Access > Integrations > App Store Connect API: generate a team
   key with the Admin role and download the `.p8` (it can only be downloaded once).
2. In the GitHub repo, Settings > Secrets and variables > Actions, add:
   - `ASC_API_KEY_P8`: the whole contents of the `.p8` file
   - `ASC_API_KEY_ID`: the key ID shown beside it
   - `ASC_API_KEY_ISSUER_ID`: the issuer ID at the top of that page
   - `RELEASE_DEPLOY_KEY`: the private half of a write-access deploy key, used to push the version bump past `main`'s ruleset
3. In TestFlight, keep automatic distribution on for the internal group.

A missing secret fails the workflow before it bumps anything.

### Push updates later

The Live Activity is updated by the app while it refreshes. To update it from a server via
APNs: add the Push Notifications capability to the app target, set `ActivityPush.enabled` to
true, implement an `ActivityPushRegistrar` that sends the push token to the Worker, and have
the Worker send `liveactivity` pushes with the same `ContentState` JSON.
