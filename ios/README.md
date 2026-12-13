# Tiny Transit for iPhone

The native app: the same illustrated corridor map and trip options as the web page, drawn
with SpriteKit, plus a Live Activity on the Lock Screen and in the Dynamic Island for the
vehicle you are tracking. SwiftUI, iOS 27, Swift 6 with complete strict concurrency, Swift
Testing. Plain Xcode project, no generator.

## Layout

- `TinyTransit/Model/` Codable mirrors of `shared/src/contract.ts`
- `TinyTransit/Logic/` Swift ports of the shared and web logic: projection, trip options,
  freshness, vehicle placement, camera clamping, tile choice, train look and layout
- `TinyTransit/Data/` the data client: `/api/static` once, `/api/snapshot` every 15 s while the
  app is active, the server clock, and fixture replay
- `TinyTransit/Map/` the SpriteKit scene and its SwiftUI wrapper
- `TinyTransit/UI/` the top bar, options sheet, place picker and settings
- `TinyTransit/LiveActivity/` starting, updating and ending the Live Activity; `ActivityPush.swift`
  is the seam for APNs updates
- `Shared/` code compiled into both the app and the widget extension (activity attributes, line badge)
- `TinyTransitWidgets/` the widget extension with the Lock Screen and Dynamic Island views
- `TinyTransitTests/` unit tests; they read `shared/fixtures/` from the repo in place
- `screenshots/` the app on fixture data in the iPhone 18 Pro simulator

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
`GoldenTests` checks the Swift ports against them to 1e-6. A Vitest test fails when the golden
files are stale, so rerun `npm run golden` after changing trip options, vehicle info, projection, freshness
or placement.

### Sprites

The vehicle sprites are PNG image sets in `Assets.xcassets/Sprites`, rendered from
`web/public/sprites/*.svg` at 3 px per sprite unit. After changing a sprite:

```bash
swift ios/scripts/render-sprites.swift
```

## Data sources

By default the app talks to the Worker at `http://localhost:8787` (`npm run dev:worker`).
The gear button opens settings for the server address and for fixture data. Launch arguments
do the same (set them in the scheme or pass them to `simctl launch`):

| Argument | Effect |
|:--|:--|
| `-fixture recorded` | Replay the recorded corridor snapshot (like the page's `?fixture=1`) |
| `-fixture sample` | The hand-placed sample that lines up with the placeholder map |
| `-fixtureAt 120` | Start the replay this many seconds in |
| `-baseURL http://192.168.1.20:8787` | Another Worker address, such as your Mac's LAN address for a phone |
| `-from powell -to embarcadero` | Preselect the trip |

## Building for your iPhone

There is no signing team in the project, so device builds need one picked once:

1. Xcode > Settings > Accounts: sign in with your Apple ID.
2. Select the project, then the `TinyTransit` target > Signing & Capabilities: keep
   "Automatically manage signing" on and choose your team. Do the same for `TinyTransitWidgets`.
3. If Xcode says the bundle id is taken, change the `me.ethanasm.tinytransit` prefix in both
   targets (and `.tests` in the test target). It is a placeholder.
4. Plug in the phone, enable Developer Mode on it when asked, choose it as the run destination and run.
5. For live data, run `npm run dev:worker` on the Mac and set the server address in the app's
   settings to `http://<mac LAN address>:8787`. Or pick Recorded data.
6. The first time you track a trip, iOS asks whether to allow Live Activities from Tiny Transit.

### Push updates later

The Live Activity is updated by the app while it refreshes. To update it from a server via
APNs: add the Push Notifications capability to the app target, set `ActivityPush.enabled` to
true, implement an `ActivityPushRegistrar` that sends the push token to the Worker, and have
the Worker send `liveactivity` pushes with the same `ContentState` JSON.
