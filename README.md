# Tiny Transit

Follow Muni, BART, Caltrain, Golden Gate Transit and SamTrans on an illustrated map of San Francisco. See which trains are approaching your station, compare trips and preview the walk to your platform.

**[Open Tiny Transit](https://tiny-transit.ethanasm.me)** · [Build for iPhone](ios/README.md) · [Support](https://tiny-transit.ethanasm.me/support) · [Privacy](https://tiny-transit.ethanasm.me/privacy)

![All SF on the web showing Muni Metro across the city, cable cars near the waterfront, BART in the Mission and Caltrain along the bay](web/screenshots/all-sf.webp)

## Find your train

**All SF** opens first on the web and iPhone. Select a station dot or name to see only vehicles approaching that stop. Choose a direction in the panel to narrow the map and arrivals together. Select **Both** to see both directions again.

| Muni at Church | BART at 16th Street / Mission | Caltrain at 22nd Street |
| --- | --- | --- |
| ![Downtown and outbound Muni arrivals at Church](web/screenshots/station.webp) | ![East Bay and Daly City directions with BART line colors](web/screenshots/bart.webp) | ![Caltrain arrivals with distinct Local, Limited and Express markers](web/screenshots/caltrain.webp) |

- **Muni** includes Metro, cable cars and streetcars. The widest view leaves out cable cars and streetcars. Zoom in once to see them, and further for buses and their routes.
- **BART** uses double tracks and square badges. Train positions are estimated from arrival predictions.
- **Caltrain** follows the tracks with cross ties. **CT•** in red means Local, **CT›** in rust means Limited and **CT»** in crimson means Express. A plain **CT** means the service type is unknown.

Select a track in the legend to isolate a service, or choose a vehicle for its destination, last update and next stops. The pointer shows the direction of travel. Rings pulse around recent reports unless Reduce Motion is on.

Vehicle cards work the same way on both maps. The map follows the vehicle until you move it, and **Follow** picks it up again. Choose one of a train’s next stops to plan a ride there. On **All SF**, choosing a bus stop centers it on the map, and the card also lists every stop on the line and the vehicles behind in the same direction. Stop lists cover the mapped portion of a line and can include branches or stops that an express trip skips. When a stop list is unavailable, the route can still appear on the map.

## Choose which vehicles to show

Open **Map settings** on the web or **Settings** on iPhone. Under **Vehicles and services**, turn agencies on or off. Expand **Muni** to choose Metro, Buses, Cable cars or Streetcar separately. A blue dot marks an active filter. **Show all** restores every vehicle type.

The same choices apply to both maps on that device. Turning off a service hides its vehicles, legend entry, arrivals and suggested trips. A trip you’ve already started stays open. Muni, BART, Golden Gate Transit and SamTrans appear on both maps. Caltrain appears on All SF.

On All SF, streetcars and cable cars appear after one zoom step, or at any zoom when you select them in the legend. Zoom in further for buses, or leave only Golden Gate Transit or SamTrans enabled to see regional buses at city scale. Both agencies run a 120. Look for the orange bridge on a green badge for Golden Gate Transit and the blue circle with a red stripe for SamTrans.

| Choose Muni services | Regional buses in All SF | Street view |
| --- | --- | --- |
| ![Muni vehicle choices alongside the other agency switches](web/screenshots/agencies.webp) | ![Regional buses with green and blue route badges](web/screenshots/regional.webp) | ![Golden Gate Transit 154 and SamTrans EPX in San Francisco](web/screenshots/buses.webp) |

## Plan a trip on iPhone or the web

Choose **Where to?** on either map and enter a San Francisco address, intersection, landmark or station. An apartment, suite or floor number is ignored. A station’s **Departures** button opens its arrivals instead. Start at your location or edit either end of the trip. Compare options, preview the walk and ride on the map, then tap **Start** to follow the steps manually. The blue dot and vehicle positions update as you go.

| All SF | Compare trips | Preview your route |
| --- | --- | --- |
| ![Citywide map on iPhone](ios/screenshots/all-sf.webp) | ![Trip options to the Ferry Building](ios/screenshots/choices.webp) | ![Walking and transit directions on the night map](ios/screenshots/preview.webp) |

The planner uses rail, cable cars and streetcars with up to one transfer. Buses are visible on the map but excluded from directions. Walking paths follow street centerlines and may miss crossings, stairs and closures. Addresses are approximate. Live estimates use recent vehicle positions. Other times use typical speeds and assumed waits. Trips outside walking range of the network may have no results.

Switch to **Market Street** for departures between Castro and the Ferry Building. Drag the slider to a stop or choose **Where to?** to find a ride. A trip that starts or ends off this stretch opens on All SF. On iPhone, a Live Activity can keep that ride on your Lock Screen.

The screenshots use recorded and sample data, including simulated location and Caltrain services. The live map follows San Francisco time for daylight and night lighting. You can also choose either appearance yourself.

## Reading the map

- **Muni, Caltrain, Golden Gate Transit and SamTrans** report GPS positions. On All SF, vehicles move between reports along their routes. Market Street shows regional buses at their reported positions, including on streets crossing Market. An older report fades after three minutes, or five for Caltrain, Golden Gate Transit and SamTrans, which are fetched every three, and a vehicle may pause while it waits for a fresh position.
- **Arrival times** on both maps are Muni’s own predictions for trains, streetcars and cable cars. BART times are marked “~” or “estimated”, and so is any All SF time worked out from a vehicle’s position because no prediction came with it.
- **BART** uses a dashed vehicle outline for estimates on Market Street. All SF marks estimates in the vehicle card. Train lengths are illustrative.
- **On Market Street**, a see-through vehicle is underground or behind a building. The small cars in the background are simulated traffic.
- **Offline**, the installed web app can reuse previously viewed tiles. The iPhone app includes an overview of San Francisco. Detailed tiles load as you zoom, and live reports require a connection.

## Run locally

Use Node 26, as specified in [`.nvmrc`](.nvmrc). From the repository root, run

```sh
npm ci
npm run dev
```

Open [the recorded Market Street trip](http://localhost:5173/?fixture=1) or [the sample scene](http://localhost:5173/?fixture=sample). Both work without an API token. Fixture mode turns off live polling, including the All SF vehicle feed. It works only on the dev server: the public build ignores `?fixture` and leaves the recordings out.

For live data, copy `worker/.dev.vars.example` to `worker/.dev.vars` and set `API_511_TOKEN` there. Keep the token out of source control. Run `npm run build:web` followed by `npm run dev:worker` and open the local URL that Wrangler prints. The Worker serves the built web app and its API together.

In production the Worker also sends its logs to [Axiom](https://axiom.co) when the `AXIOM_TOKEN` secret is set. Without it, logs go to the console only.

For the native app, open `ios/TinyTransit.xcodeproj` in Xcode and select the **TinyTransit** scheme. The [iPhone guide](ios/README.md) covers the Simulator, replay settings, Live Activities and TestFlight.

### Checks

```sh
npm run typecheck
npm test
npx playwright install chromium
npm run e2e
npm run build:web
```

## How it works

The [web app](web/) uses TypeScript and Canvas. The [iPhone app](ios/) uses SwiftUI, SpriteKit and Core Graphics. They share the same illustrated tiles, vehicle designs and [test recordings](shared/fixtures/).

A [Cloudflare Worker](worker/) and one Durable Object share upstream requests across visitors. The apps can poll more often than the transit agencies refresh their data. Both maps share one regional 511 vehicle request every three minutes while active. It preserves the operator prefix on regional bus routes and uses the next reserved request to check Caltrain directly if regional train reports are stale or missing.

| Endpoint | Contents |
| --- | --- |
| `/api/static` | Market Street stops, route shapes and line styles |
| `/api/snapshot` | Corridor vehicles, trips and arrival predictions |
| `/api/health` | For uptime checks. Says whether each live feed is `ok`, `failing` (every fetch for 15 minutes failed) or `idle` (nobody has asked in 30 minutes). Answers 503 when the app fails or no feed works. One agency out, which includes a refused 511 token, is `"status":"degraded"` with a 200. It never calls 511 or BART. |
| `/api/sf-vehicles?buses=1` | Citywide rail and bus reports with headings and destinations. Omit the query for rail only. `upcoming` has BART trains with times to list but no place on the map yet. `stale` says when Muni or BART data is behind. |
| `/api/sf-vehicles?buses=regional` | Golden Gate Transit and SamTrans positions with GPS coordinates and compass bearings for Market Street |

Google and Apple sign-in is in [`worker/src/accounts/`](worker/src/accounts/), with its D1 tables in [`worker/migrations/`](worker/migrations/). Subscriptions, sold by Stripe on the web and Apple on iPhone and recorded by RevenueCat, are in [`worker/src/billing/`](worker/src/billing/), along with the pass that opens the live data to subscribers. The prices and the countries the website sells in are in [`shared/src/prices.ts`](shared/src/prices.ts), and checkout refuses to start unless Stripe's price says exactly the same. In the EU and the UK a subscriber can withdraw within 14 days and gets the last payment back. The emails the law asks for there go through Resend ([`worker/src/billing/emails.ts`](worker/src/billing/emails.ts)), and without a `RESEND_API_KEY` the website doesn't sell there for real money. The iPhone app uses the same accounts, with its session in a header instead of a cookie. All of it is switched off: without a `BILLING_MODE` setting, `/api/account`, `/api/auth/*`, `/api/billing/*` and `/api/pass` don't exist, and the live data is open to everyone. The page follows the server: when it is turned away it plays a recorded demo ([`web/public/demo/sf.json`](web/public/demo/sf.json), made by `npm run record:demo`) and offers sign-in and a subscription ([`web/src/ui/account.ts`](web/src/ui/account.ts)).

### Test copy

Sign-in and payment are tried on a private second Worker, [`worker/wrangler.test.jsonc`](worker/wrangler.test.jsonc), with the providers' test modes and its own database. It plays recorded trains, so it never calls 511, and only people named in its `TEST_PEOPLE` secret can sign in. The list is read at sign-in, so taking someone off it also means deleting their account there. The deploy workflow updates it after the live site. After adding a file to `worker/migrations/`, run `npx wrangler d1 migrations apply ACCOUNTS --remote -c worker/wrangler.test.jsonc`.

The [shared code](shared/) handles feed decoding, projection and trip logic. The [build tools](tools/) generate schedule and street data. See the [Market Street renderer](art/pilot/CORRIDOR.md), [All SF terrain and tile pipeline](art/sf/README.md) and [vehicle drawings](art/draw_vehicles.py) to rebuild the artwork.

After [CI](.github/workflows/ci.yml) passes on `main`, the [web workflow](.github/workflows/deploy.yml) deploys the Worker and site. Changes to the iPhone app or its bundled data also trigger the [TestFlight workflow](.github/workflows/testflight.yml). See the [App Store checklist](docs/APP_STORE.md) for release preparation.

## Credits and license

Transit data provided by [511.org](https://511.org) for Muni, Caltrain, Golden Gate Transit and SamTrans and by [BART](https://www.bart.gov/schedules/developers). Tiny Transit is independent of the transit agencies.

The maps use © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under the ODbL, plus elevation, building, street and aerial survey data from USGS, DataSF, NOAA, USDA and other sources. [Third-party notices](NOTICE.md) list the providers, terms and required attribution.

Copyright © 2026 Ethan Smith. The code is public to read, learn from and change. The [PolyForm Shield License 1.0.0](LICENSE) covers the project’s original code, documentation and artwork. In short, it allows any use except providing a product that competes with Tiny Transit or with another product the owner makes from this code; the license text decides. Versions published under the MIT License keep that license. Third-party data and trademarks retain their own terms.

[Contributing](CONTRIBUTING.md) · [Report a security issue](SECURITY.md)
