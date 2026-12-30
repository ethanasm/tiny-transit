# Tiny Transit for iPhone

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
- `TinyTransit/UI/` the glass top bar, the planner sheet (departures, results, following view,
  vehicle card), the search, the Market Street slider and corridor rail, and settings
- `TinyTransit/LiveActivity/` starting, updating and ending the Live Activity; `ActivityPush.swift`
  is the seam for APNs updates
- `Shared/` code compiled into both the app and the widget extension (activity attributes, line badge)
- `TinyTransitWidgets/` the widget extension with the Lock Screen and Dynamic Island views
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

**All SF** is the left tab and the default map. Opening a corridor trip with
launch arguments or returning to an active Live Activity at launch selects
**Market Street**. The last saved corridor trip is available on that tab.

In **Settings → Vehicles and services**, choose Muni, BART, Caltrain, Golden Gate
Transit and SamTrans. Expand Muni to select Metro, Buses, Cable cars or
Streetcar. Settings apply to both maps and persist on the device. Hidden services no longer
appear in arrivals or new trip options. Both maps show regional buses.
Caltrain appears on All SF. To see regional buses at city scale,
turn off Muni, BART and Caltrain.

On **All SF**, pinch or double-tap to zoom and drag to pan.
Match each rail service to its track pattern in the legend. Tap a pattern to isolate
that service and tap again to show all services. Colored badges identify routes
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
any zoom when picked in the legend, on a station's board or in a trip.
Where badges would overlap they shrink, then become dots in the line's color with
a point in the direction of travel: round for trains, square for buses. Tap a dot
to select that vehicle. Dots sharing a spot are drawn side by side. Zoom in to
turn them back into badges and to see more names.
Buses appear at medium zoom. Zoom closer to see thin red bus
routes and local stop names. Tap a stop for its lines or a vehicle for its destination
and report age. BART train length is illustrative. Vehicles move between reports
along available route shapes unless Reduce Motion is enabled. The fit button shows the whole network. Switching back
restores the trip, camera and planner.

**Where to?** opens the same search on either map: San Francisco stations, landmarks,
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

Settings links to the [privacy policy](https://tiny-transit.ethanasm.me/privacy) and
[support](https://tiny-transit.ethanasm.me/support). `TinyTransit/PrivacyInfo.xcprivacy`
declares app-local preferences and recent trips in UserDefaults (`CA92.1`) and elapsed
time for movement on the map (`35F9.1`). Review the [required reasons](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitype)
whenever the app's data use changes.

### Subscription and account

The server decides who needs a subscription. While payment is switched off there, live data is open
and nothing here shows: no pass is asked for, RevenueCat isn't started and Settings shows no account.
Opening Settings asks the server once whether that is still so.
Once the server answers 402, `Access` (`TinyTransit/Account/`) gets a pass with the signed-in
session, or with the App Store's own record of a subscription on this iPhone. Only a clear no locks
the app, so it keeps working offline.

- **Locked:** the website's recorded demo plays on All SF, with the plans and sign-in.
- **Failed payment:** access ends with the days already paid for, and the paywall leads to the payment
  to fix instead of the plans. Keep Apple's Billing Grace Period off in App Store Connect.
- **After a purchase:** the app thanks them, also when they paid on the website, and offers sign-in once
  to those without an account, with **Not now**. Paying never needs an account.
- **Settings, Account and subscription:** sign-in, managing, restoring, signing out, deleting the
  account, and the support ID of a purchase made without one.
- `RevenueCatKey` in `Info.plist` and `Debug-Info.plist` is RevenueCat's public key, which is
  meant to ship in the app. Without it nothing can be bought.
- Sign in with Apple and the end of Google's page need `ios/TinyTransit.entitlements`
  (`Debug-TinyTransit.entitlements` adds the private test site). Each domain has to name the app in `web/public/.well-known/apple-app-site-association`.
- `-paywall map` shows the paywall with sample prices in the simulator. `failed` and
  `failed-web` show it after a failed payment; `plans`, `account`, `paid` and `thanks` open the screens after it.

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
the map has room for it. `ChromeLayout` (`TinyTransit/Logic/ChromeLayout.swift`) makes those
calls for a window size and safe area, and `ChromeLayoutTests` pins them for each screen below.

On the narrow layout a vehicle's card, on either map, and the following view size to their content, up to a cap
that keeps 200 points of map open under the top bar, or a quarter of the screen where that is
more, so the vehicle they describe stays in view (`SheetKind.mapKeep`). The map gets less only on
a window too short for the title, the Follow or Track button and 96 points of what lies between.
Their title stays put, the rest scrolls, and the Follow or Track button is pinned at the bottom
of the sheet. `SheetMetrics` adds up the sheet's spacing for that cap and is tested with it.

In that strip of map, the slider (or the rail while following) shows only when the open map is
at least 220 points tall, and never beside a vehicle card. The credits line shows over the
departures and the results with 90 points of open map, beside the following view with 220, and
never beside a card; it is always in Settings too (`StripChrome`).

### iPhone Duo

| Screen | Size | Layout |
|:--|:--|:--|
| Folded | 466 x 678 pt, sensor bar down the right edge (84 pt trailing and 34 pt bottom safe area) | The phone layout inside 382 pt: the glass sheet, with a card capped to keep 200 pt of map open |
| Unfolded | 669 x 951 pt, a plain rounded rectangle | Docked: a 340 pt panel beside the map; a card takes the panel, as 309 pt of map is too narrow to float it |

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
saved development overrides and ship without a local-network exception. Settings shows credits,
privacy, support and version information.

Debug also offers server and fixture controls in Settings. A blank server, or a loopback address
on a phone, uses the deployed Worker. The simulator also accepts explicit fixture arguments in
Release. Pass launch arguments in the scheme or with `simctl launch`.

| Argument | Effect |
|:--|:--|
| `-allSF 1` or `-allSF 0` | Start on All SF or Market Street explicitly |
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
Apple account can't use Sign in with Apple or associated domains, so with one, also clear the
app target's `CODE_SIGN_ENTITLEMENTS`; sign-in then doesn't work.

## Releases and TestFlight

The App Store Connect record is "Tiny Transit: Live Metro Map", bundle id
`me.ethanasm.tinytransit`. Releases are automatic: when CI passes on a merge to `main` that
changed `ios/`, the maps in `web/public/lidar/` and `web/public/sf/` or the bundled `shared/` data, `.github/workflows/testflight.yml`
picks the next version, archives the app and uploads it, and the internal testers' group gets it
by itself once App Store Connect has processed it. The Actions tab can also run the workflow by
hand, with a `bump` choice of auto, patch, minor or none.

To try buying before payment is on at the live server, run it with `test_copy` ticked. That build
is called "Transit Test", plays recorded trains and talks to the private
[test copy](../README.md#test-copy). TestFlight purchases are free there. Sign-in isn't set up for
it, so sign out of the normal app first: both share one saved sign-in. Wait until no other
TestFlight run is going. The build replaces the normal app until the next one, or until you install
an earlier one from TestFlight. Tick `dry_run` as well to sign it without uploading.
`ios/scripts/check-server.sh` stops every other build from uploading if it could reach the test
copy, and stops test builds from version 1.0.0 on.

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

In an All SF trip, choose **Track on Lock Screen** to start it with a Live Activity, or
**Start** to go without one and opt in later. The Lock Screen, the Dynamic Island and the trip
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

Stop tracking removes the activity without ending the trip. **End** in the top bar leaves a
started trip in one tap, and **×** in the same corner closes one not started yet. Ending,
finishing or replanning a trip also ends its activity. On a cold launch the previous All SF
activity can be stopped from the map without restoring GPS data. Market Street counts
down to boarding, then to getting off. The app ends that activity a minute after the ride arrives,
so with the phone still locked it stays until the app is next opened or iOS removes it. Its **×**,
and the back button from the options to departures, end the ride and take it off the Lock Screen,
boarded or not. A ride of another trip stays there. Test both flows with Live Activities allowed
and denied on a signed device.

### Push updates later

The Live Activity is updated by the app while it refreshes. To update it from a server via
APNs: add the Push Notifications capability to the app target, set `ActivityPush.enabled` to
true, implement an `ActivityPushRegistrar` that sends the push token to the Worker, and have
the Worker send `liveactivity` pushes with the same `ContentState` JSON.
