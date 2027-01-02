# Tiny Transit for iPhone and iPad

The app opens on **All SF** to follow transit across the city.
Switch to **Market Street** to explore the corridor from the Ferry Building to
Castro with the slider. A Live Activity keeps the ride you track on the Lock Screen
and in the Dynamic Island. It uses SwiftUI, SpriteKit, Core Graphics and Swift Testing. It runs on iOS 26 and later and builds with the iOS 27 SDK,
with Swift 6 strict concurrency and a plain Xcode project.

## Layout

- `TinyTransit/Model/` Codable mirrors of `shared/src/contract.ts`
- `TinyTransit/Logic/` Swift ports of the shared and web logic: projection, trip options,
  freshness, vehicle placement, camera clamping, tile choice, train look and layout, the bay's
  water textures (`Water.swift`, the same pixels as the page's), and the
  planner from the web redesign (departures, places and search, result rows, the corridor strip,
  the following view, the Market Street slider and the sheet's snaps), and where the planner goes
  for a window size (`ChromeLayout`)
- `TinyTransit/Data/` the data client: `/api/static` once, `/api/snapshot` every 15 s while the
  app is active, the server clock, and fixture replay. All SF polls `/api/sf-vehicles?buses=1` every 15 s
  only when visible, active and using live data
- `TinyTransit/Map/` the SpriteKit scene and its SwiftUI wrapper, and the moving water on the bay
  (`WaterNode.swift`: one sprite and a shader over the art's water mask). `CityCanvas.swift` draws
  the All SF tile pyramid and routes. `CityVehicles.swift` animates reports on a separate layer
- `TinyTransit/UI/` the look (`Theme.swift`, `Controls.swift`), the one sheet over both maps
  (`MapSheet.swift`) and what goes in it (departures, stations, trips, vehicle cards), the map menu,
  the search, the Market Street slider and corridor rail, the account and the first screen
- `TinyTransit/LiveActivity/` starting, updating and ending the Live Activity; `ActivityPush.swift`
  is the seam for APNs updates
- `Shared/` code compiled into both the app and the widget extension (activity attributes, line badge, the
  departures widget's storage, requests and timing)
- `TinyTransitWidgets/` the widget extension with the Lock Screen and Dynamic Island views, and the
  departures widget
- `TinyTransitTests/` unit tests; they read `shared/fixtures/` from the repo in place
- `screenshots/` the All SF map, trip options and preview on an iPhone 18 Pro Max simulator
  using recorded and sample positions, plus older Market Street and Live Activity examples

<img src="screenshots/all-sf.webp" alt="Muni, BART and Caltrain in All SF" width="260"> <img src="screenshots/choices.webp" alt="Compare trips to the Ferry Building" width="260"> <img src="screenshots/preview.webp" alt="Night preview with walking and rail directions" width="260">

## Build and test

Open `TinyTransit.xcodeproj` in Xcode 27 and run the `TinyTransit` scheme, or:

```bash
cd ios
xcodebuild test -project TinyTransit.xcodeproj -scheme TinyTransit \
  -destination 'platform=iOS Simulator,name=iPhone 18 Pro,OS=27.2'
```

Debug, TestFlight and App Store builds use the same Market Street art in `web/public/lidar/` and All SF assets in `web/public/sf/`.
The build copies the tiles named by its manifest, the extent, the water and occlusion
masks, and the night windows. Missing files fail the build. All configurations support Auto, Day and
Night lighting. Fixture files are bundled only for Debug and simulator builds.

The map fills the screen, with one sheet over it and one button. The sheet has three heights:
drag it, or tap its handle (**Make the panel taller**, **Make the panel smaller**). The top right
button opens the map menu: which map, day or night, the services with each line’s drawing, zoom
buttons and credits. A dot on the button means that a service is hidden. Under it, on **All SF**, is
the button that brings the map back to you.

**All of San Francisco** is the default map. Opening a corridor trip with
launch arguments or returning to an active Live Activity at launch selects
**Market Street**. The last saved corridor trip is available on that map.

In the map menu, switch Muni Metro, Muni buses, Cable cars, Streetcars, BART, Caltrain,
Golden Gate Transit and SamTrans on or off. This applies to both maps and persists on the device. Hidden services no longer
appear in arrivals or new trip options. Both maps show regional buses.
Caltrain appears on All SF. To see regional buses at city scale,
turn off Muni, BART and Caltrain.

On **All SF**, pinch or double-tap to zoom and drag to pan.
The map menu shows how each rail service's track is drawn. Colored badges identify routes
and point in the direction of travel. Select a vehicle to highlight its full route
in color. It opens the same card as on Market Street: how recent its position is, its
next stops with estimated times, and **Follow**, which keeps it in the middle of the open map
until you move the map. Tap a train's next stop for a trip there on that train, or a bus's to
find it on the map. Below them, **All stops** lists the whole line and **behind it** the vehicles
following in the same direction. The full list can include stops on
branches and stops skipped by express trips. A card opened from a station's departures closes
back to them. Caltrain badges show CT• for Local, CT› for Limited and CT» for
Express. Plain CT means the service type is unknown. Tap a train to read
its full service name. Every reported Metro, BART and Caltrain train stays on the map at every zoom level.
Streetcars, cable cars and their tracks appear one zoom step in from the opening view, or at
any zoom when picked on a station's board or in a trip.
Each service has its own shape on the map, in lists and in the map menu: a circle for Metro,
a square for BART, a pill for Caltrain, a diamond for streetcars, a dome for cable cars and a
rounded rectangle for buses. A badge shows its line, with an arrowhead beside it in the direction
of travel. Where badges would overlap they become small markers of the same shape with an arrow
inside. Tap one to select that vehicle. Small markers sharing a spot are drawn side by side.
Zoom in to turn them back into badges and to see more names. The sizes are the website's
(`web/src/map/sf-marks.ts`) and are in `Logic/CityMarks.swift`.
Buses appear at medium zoom. Zoom closer to see thin red bus
routes and local stop names. Tap a stop for its lines or a vehicle for its destination
and report age. BART train length is illustrative. Vehicles move between reports
along available route shapes unless Reduce Motion is enabled. The fit button shows the whole network. Switching back
restores the trip, camera and planner.

The phone's home has a search for stops and lines. Its **Plan a trip** asks where from and
to, lists the ways to go and shows one of them step by step before it starts. The time to leave by or to arrive at, and the
choice of routes, are switched off until they are checked; `-tripTimes 1` shows them in debug and
simulator builds. Each end opens the trip's own search,
which is **Where to?** on Market Street, on a phone on its side and with "New home screen" off in the map menu: San Francisco stations, landmarks,
street addresses and intersections, with one list of recent places. On **Market Street** its own
places come first, in order along it, with the ride from your start, and a trip between two of them
is planned there. Any other trip opens on **All SF**. **Departures** beside a station opens its
board instead. Location access is optional. The app uses Core
Location in the foreground and checks coordinates on device. Search and routing
run locally in JavaScriptCore using `shared/data/city-planner.js` and
`shared/data/city-network.json`. Recent places exclude **My location**.
The preview shows walking paths and rail legs. Times are estimates, using
fresh city vehicle reports where possible. **Start** shows each leg in turn.
Tap a station to see approaching vehicles, then choose a direction to filter
both the list and map. **Both** clears the direction filter. Tap a row to select its
soonest vehicle.

All SF ships with `web/public/sf/rail.json`, `bus.json`, `overview.jpg`, `detail.json` and four
levels of 512-pixel JPEG tiles. Higher zoom levels (z4–z6) fetch only the visible
1024-pixel WebP tiles listed in the index from the public Tiny Transit site. Both
formats clip edge tiles to the drawing. The bundled map remains visible while the
closer view loads or when no network is available.

For a simulator screenshot, pass `-fixture recorded -allSF 1`. Recorded fixtures
have no citywide vehicle positions and use only bundled artwork by default.
To try local detail tiles, serve `web/public` on localhost and add
`-sfDetailURL http://127.0.0.1:9801` with the matching port.

The account page links to the [privacy policy](https://tiny-transit.ethanasm.me/privacy) and
[support](https://tiny-transit.ethanasm.me/support). `TinyTransit/PrivacyInfo.xcprivacy`
declares app-local preferences and recent trips in UserDefaults (`CA92.1`) and elapsed
time for movement on the map (`35F9.1`). Review the [required reasons](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitype)
whenever the app's data use changes.

### Subscription and account

The server decides who needs a subscription. While payment is switched off there, live data is open
and nothing here shows: no pass is asked for, RevenueCat isn't started, and the account page is
titled Settings, with only help and credits. Opening it asks the server once whether that is still so.
Once the server answers 402, `Access` (`TinyTransit/Account/`) gets a pass with the signed-in
session, or with the App Store's own record of a subscription on this iPhone. Only a clear no locks
the app, so it keeps working offline.

- **Locked:** the first screen says what the app is for over the night map, with the plans and sign-in.
  **See the demo** opens the website's recorded demo on All SF, marked as a recording.
- **Failed payment:** access ends with the days already paid for, and the paywall leads to the payment
  to fix instead of the plans. Keep Apple's Billing Grace Period off in App Store Connect.
- **After a purchase:** the app thanks them, also when they paid on the website, and offers sign-in once
  to those without an account, with **Not now**. Paying never needs an account.
- **The account page:** sign-in, managing, restoring, signing out, deleting the
  account, and the support ID of a purchase made without one.
- `RevenueCatKey` in `Info.plist` and `Debug-Info.plist` is RevenueCat's public key, which is
  meant to ship in the app. Without it nothing can be bought.
- Sign in with Apple and the end of Google's page need `ios/TinyTransit.entitlements`.
  Its domain has to name the app in `web/public/.well-known/apple-app-site-association`.
- `-paywall welcome` shows the first screen with sample prices in the simulator, and `map` its demo. `failed` and
  `failed-web` show it after a failed payment; `plans`, `account`, `paid` and `thanks` open the screens after it.

### Free map

Without a subscription the app asks the server once, as it opens, for `/api/public/sf-vehicles`. While the Worker's
`PUBLIC_MAP` is off the answer is 402 and the paywall shows. Once it is on, the same app shows the new home's free map
(`UI/PhoneFree.swift`), and keeps that answer for the next launch. **Switching `PUBLIC_MAP` on therefore opens the map in every installed
app that has this code.** Switched off again, each of those shows the map for a moment at its next launch.

### Departures widget

The screen that chooses its stops is under the map menu's "Widget & Live Activities". What it is built on:

- **Data:** it downloads the same feed as All SF and works out its stops on the phone with
  `shared/data/stop-departures.js`, so the server never learns which stop is on a widget. That script is the station
  boards' code without the trip planner, as a widget may use 30 MB; check that on a phone. `node tools/city/build-ios.mjs` makes it.
- **Sign-in:** once a stop is saved, `WidgetDesk` leaves the widget whatever opened the live map (the session, or the
  App Store's record) and the current pass, in a keychain that only the two share. A clear no removes them with the
  times. Signing out removes the stops too. A widget without them asks the server nothing. One that uses the App
  Store's record needs the app opened after each renewal.
- **Refreshing:** about every 30 minutes, 15 after a failure, and not between 1 and 5 AM in San Francisco. All
  widgets share one answer.
- **Old times:** minutes count down for 5 minutes, then only clock times show, and after 45 minutes nothing does. When
  the server couldn't be reached, nothing shows after the 5 minutes.
- **Timetable:** it has no buses from Muni's timetable, as the app's boards do, so it can say "No live departures"
  when they still list some.
- **Look:** `Shared/DeparturesFace.swift`, which the app's preview uses too. A favorite is one line one way from a stop.
  "Hide details when locked" goes by whether iOS asks for a private version, which depends on the phone's own Lock
  Screen settings, so check it on a phone.
- **Shared storage:** the App Group `group.me.ethanasm.tinytransit`, in both entitlements files and in `WidgetStore`.
  Without it nothing is shared, and the widget only says to choose a stop.
- **After an update** the app moves the saved stops to where its map has them (`WidgetDesk.settle`).
- **Still to do:** a saved commute as a favorite, now that the app has saved commutes (`commuteStop` in the planner gives
  its stop), and the checks on a phone.

### Parity with the TypeScript

`npm run golden` writes `shared/fixtures/golden/*.json` from the TypeScript logic, and
`GoldenTests` and `PlannerGoldenTests` check the Swift ports against them to 1e-6. A Vitest test
fails when the golden files are stale, so rerun `npm run golden` after changing trip options,
vehicle info, projection, freshness, placement, or the planner code in `web/src/ui/`
(departures, places, results, strip, following, market).

### Layout on wide windows

The app runs in portrait and landscape. `ChromeLayout` (`TinyTransit/Logic/ChromeLayout.swift`)
decides from the window's size, with the website's rules, and `ChromeLayoutTests` pins them:

- A window at least 640 points wide and wider than it is tall has a panel over the left of the map in
  place of the sheet: 360 points wide on a phone on its side, 390 on anything taller.
- Another window 600 points wide or more has a sheet 480 points wide at the bottom left.
- Any other has the sheet across the whole width.

`SheetSnaps.swift` works out the sheet's three heights. The lowest shows the title or the search and
the pinned button, the middle one is 54% of the window (66% for trip options), and the tallest stops
60 points under the status bar. A ride on Market Street is as tall as its contents, and a trip on All SF opens at 58%, so that
the train coming to the rider stays in view. `SheetMetrics` adds up the
sheet's spacing for that and is tested with it. The first sheet keeps the height the rider gave it.

In the map above the sheet, the slider (or the rail while following) shows only with 250 points of
open map, and never beside a vehicle card. "Powered by 511.org · © OpenStreetMap · Credits" sits
just over the sheet while there are 60 points of map (`StripChrome`), and at the end of the sheet's list.

### iPhone Duo

| Screen | Size | Layout |
|:--|:--|:--|
| Folded | 466 x 678 pt, sensor bar down the right edge (84 pt trailing and 34 pt bottom safe area) | The phone layout inside 382 pt, with the sheet |
| Unfolded | 669 x 951 pt, a plain rounded rectangle | The sheet, 480 pt wide at the bottom left; on its side (951 x 669 pt), the 390 pt panel |

In Book mode, a vertical division reported by iOS 27.1 or later keeps the map and planner
clear of the fold. The All SF directory on the leading page opens station arrivals. Choosing a
route replaces the directory with the itinerary. Market Street keeps its departure list on the
leading page, and both maps their vehicle card. A flat screen uses the usual layout.

The simulator boots folded, and the app runs there as on any phone. The Duo has two displays, so
`xcrun simctl io <device> screenshot` needs `--display=1` for the folded one. `simctl` cannot
unfold it, so to see the inner layout, host `ContentView` in a window of that size from a test
and render it to a PNG.

```swift
let window = UIWindow(windowScene: UIApplication.shared.connectedScenes.first as! UIWindowScene)
window.frame = CGRect(x: 0, y: 0, width: 669, height: 951)
window.rootViewController = UIHostingController(rootView: ContentView(model: model))
window.makeKeyAndVisible()
// Let the model refresh and the map settle for a few seconds, then:
let png = UIGraphicsImageRenderer(bounds: window.bounds)
  .image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }.pngData()
```

Build `model` on a `TransitStore` over the recorded fixture, as `AppModelTests` does. Resizing the
same window between 466 x 678 and 669 x 951 stands in for folding and unfolding: the trip and an
open card carry across both ways.

### Sprites

The vehicle sprites are PNG image sets in `Assets.xcassets/Sprites`, rendered from
`web/public/sprites/*.svg` at 3 px per sprite unit. After changing a sprite:

```bash
swift ios/scripts/render-sprites.swift
```

## Data sources

TestFlight and device Release builds always use https://tiny-transit.ethanasm.me. They ignore
saved development overrides and ship without a local-network exception. The account page shows credits,
privacy, support and version information.

Debug also offers server and fixture controls on the account page. A blank server, or a loopback address
on a phone, uses the deployed Worker. The simulator also accepts explicit fixture arguments in
Release. Pass launch arguments in the scheme or with `simctl launch`.

| Argument | Effect |
|:--|:--|
| `-allSF 1` or `-allSF 0` | Start on All SF or Market Street explicitly |
| `-home phone`, `-home old` | All SF's first screen: the new one, with a stop and one way from it, or the one before it. Without either, the new one shows unless "New home screen" is off in the map menu. Recorded data always has the old one |
| `-home free` | The new home as someone without a subscription has it: lines, stops and vehicles, and no times. Needs a server with its free map switched on, or the home with times shows for a subscriber and the paywall for anyone else |
| `-tripUpdatesShown 1` | On the new home, ask about trip updates as a trip starts. Sends nothing, as updates themselves stay off |
| `-phoneTrip "<hex>"` | On the new home, take up this kept trip (`KeptTrip` as JSON, in hex between angle brackets), as after closing the app on the way |
| `-fixture recorded` | Replay the recorded corridor snapshot on Market Street (like the page's `?fixture=1`) |
| `-fixture sample` | The hand-placed Market Street sample |
| `-fixtureAt 120` | Start the replay this many seconds in |
| `-baseURL http://localhost:8787` | The Debug-only dev Worker (`npm run dev:worker`) in the simulator; on a phone use the Mac's LAN address, such as `http://192.168.1.20:8787` |
| `-from powell -to embarcadero` | Open the Market Street trip. With `-to` alone the trip starts from the place in view |

## Building for your iPhone

The project is signed by Ethan's team (`DEVELOPMENT_TEAM = RWT3WVHZ4F`) with automatic signing.

1. Xcode > Settings > Accounts: sign in with an Apple ID on that team.
2. Plug in the phone, enable Developer Mode on it when asked, choose it as the run destination and run.
3. Live data comes from the deployed Worker. In Debug, to use a dev Worker instead, run `npm run dev:worker`
   on the Mac and set the server address in the app's settings to `http://<mac LAN address>:8787`.
   Or pick Recorded data.
4. The first time you track a trip, iOS asks whether to allow Live Activities from Tiny Transit.

Someone without access to that team picks their own team in each target's Signing &
Capabilities and changes the `me.ethanasm.tinytransit` bundle id prefix in every target. A free
Apple account can't use Sign in with Apple, associated domains or Push Notifications, so with one, also take
their three keys out of `TinyTransit.entitlements`; sign-in then doesn't work.

The App Group needs a name of its own too: change it in both entitlements files and in
`Shared/WidgetStore.swift`.

## Releases and TestFlight

The App Store Connect record is "Tiny Transit: Live Metro Map", bundle id
`me.ethanasm.tinytransit`. Releases are automatic: when CI passes on a merge to `main` that
changed `ios/`, the maps in `web/public/lidar/` and `web/public/sf/` or the bundled `shared/` data, `.github/workflows/testflight.yml`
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

The workflow archives unsigned (no certificate, profile or Apple account), then
`xcodebuild -exportArchive` signs for the App Store with Xcode's automatic signing and the team's
cloud-managed Apple Distribution certificate (`ExportOptions.plist`). So there are no
certificates or profiles in the repo or the secrets, and the archive step can't create a
certificate; the export reuses the cloud-managed one Apple keeps. (The first
version archived with automatic signing, which made a new Apple Development certificate on every
fresh runner until the team hit Apple's limit.) To see the team's certificates, run the workflow
by hand with `list_certificates` ticked; `dry_run` archives and signs without uploading, bumping
or tagging.

It needs an App Store Connect API key with the **Admin** role:

1. App Store Connect > Users and Access > Integrations > App Store Connect API: generate a team
   key with the Admin role and download the `.p8` (it can only be downloaded once).
2. In the GitHub repo, Settings > Secrets and variables > Actions, add:
   - `ASC_API_KEY_P8`: the whole contents of the `.p8` file
   - `ASC_API_KEY_ID`: the key ID shown beside it
   - `ASC_API_KEY_ISSUER_ID`: the issuer ID at the top of that page
   - `RELEASE_DEPLOY_KEY`: the private half of a write-access deploy key, used to push the version bump past `main`'s ruleset
3. In TestFlight, keep automatic distribution on for the internal group.

A missing secret fails the workflow before it bumps anything.

### All SF tracking

On All SF, **Start this trip** under an option starts it. **Track on Lock Screen** in the trip adds a
Live Activity. The Lock Screen, the Dynamic Island and the trip
sheet show one stage at a time (`CityTrip.swift`, `TripStage`): the time left to be at the
station, then the time until the train leaves, then the time left on board.

While the app is open, each report of the vehicles brings the trip up to date and moves it on
(`follow` in `shared/src/city-trip.ts`). A stop counts as passed once its predicted time is over and the train,
from where it was last seen, can have got there (`by` on each call). The last two stops allow for a
train making good time, so that "Get off next" isn't late. Nothing updates the activity while the phone is locked:
its countdown runs on the phone, and at `staleDate`, when the train should leave, the system
redraws it with the next stage it already holds. So it needs no signal, but the system can be a
minute or two late to redraw, which is why the Lock Screen says where to get off from the start.
A delay after the app was last open does not show until it is opened again. An overdue trip stays
for ten minutes after its last known arrival, or one minute once it is known to have arrived, from
current reports or with the rider at the end of the last walk (`noteArrival` in `CityJourney.swift`). Its text gives clock times, not
minutes, for the same reason.

Stop tracking removes the activity without ending the trip. The **×** beside the trip's
title ends it in one tap. Ending,
finishing or replanning a trip also ends its activity. On a cold launch the previous All SF
activity can be stopped from the map without restoring GPS data. Market Street counts
down to boarding, then to getting off. The app ends that activity a minute after the ride arrives,
so with the phone still locked it stays until the app is next opened or iOS removes it. Its **×**,
and the back button from the options to departures, end the ride and take it off the Lock Screen,
boarded or not. A ride of another trip stays there. Test both flows with Live Activities allowed
and denied on a signed device.

### Updates while the phone is locked

Built and switched off: `ActivityPush.available` is false, so the app asks for no push token and sends nothing.
With it on, and with the rider's yes (`ActivityPush.key` in the defaults, which the trip's own question sets), `TripUpdates` gives the
Worker the activity's token and the trip: its stations, lines and times, never where it starts or ends. The Worker
then sends the same card that `CityActivity` makes ([Trip updates](../worker/README.md#trip-updates)). The card fills in
the destination by itself, and it stays right when no update arrives. All SF trips by train only.

The App ID allows Push Notifications, and `TinyTransit.entitlements` asks for them with `aps-environment`. It says
`development`, for Apple's test server and builds from Xcode; the App Store export changes that to `production`, which a dry run
of `testflight.yml` checks. What is left is the maintainer's yes, the change to the
privacy policy, and the steps at the top of `ActivityPush.swift`.
