# Tiny Transit

**See San Francisco's trains and buses moving on an illustrated map.** Find out what's coming, when to leave for it and which one to board.

**[Open the live map](https://tiny-transit.ethanasm.me)** · [Support](https://tiny-transit.ethanasm.me/support) · [Privacy](https://tiny-transit.ethanasm.me/privacy)

It covers Muni, BART, Caltrain, Golden Gate Transit and SamTrans. It runs in your browser, on a phone or a computer. An iPhone app is in testing.

![The whole city on one map, with Muni, BART and Caltrain trains on their lines](web/screenshots/all-sf.webp)

## What you can do

| See what's leaving near you | Follow a train or bus | Plan a trip |
| --- | --- | --- |
| <img src="web/screenshots/nearby.webp" alt="A list of departures near 9th Avenue and Irving Street, each with when to leave for it" width="260"> | <img src="web/screenshots/vehicle.webp" alt="A streetcar to Castro on the map, with its next stops and times" width="260"> | <img src="web/screenshots/trip.webp" alt="A trip to Oracle Park on the N, with the walk at each end" width="260"> |
| Share your location and the list tells you when to set off. Move the map to see what's leaving somewhere else. | Tap any vehicle for where it's going, its next stops and how old its position is. | Tap **Where to?** and pick a place. Press **Start** and it counts down to when you need to be at the station. |

- **Tap a station** to see everything leaving it, in one direction or both.
- **Zoom in** for cable cars and streetcars, then buses, then station entrances.
- **Hide what you don't ride** in the map settings, or tap a line in the legend to see only that service.
- **Day and night** follow the sun in San Francisco, or you can pick one.

### Market Street, up close

Switch to **Market Street** for a detailed view from Castro to the Ferry Building. Slide along it to see what's leaving each station, including the trains running underground.

![The Market Street map at Embarcadero, with departures beside it and the Ferry Building below](web/screenshots/market-street.webp)

### On iPhone

| Zoom in downtown | See each step | Count down on the Lock Screen |
| --- | --- | --- |
| <img src="docs/screenshots/iphone-downtown.webp" alt="Trains, cable cars and buses around Powell station on iPhone, with the station's entrances" width="260"> | <img src="docs/screenshots/iphone-preview.webp" alt="The night map with a countdown to being at the station and the steps after it" width="260"> | <img src="docs/screenshots/iphone-lock-screen.webp" alt="The Lock Screen counting down four minutes until the N leaves, with where to get off and when" width="260"> |

The iPhone app has the same maps and trips, and can keep your trip's countdown on the Lock Screen. It isn't on the App Store yet. You can [build it yourself](ios/README.md). These pictures play back a recorded morning.

## Good to know

- **“~” or “estimated” means a time is approximate.** That's every BART time, and any time we had to work out from a vehicle's position. Muni's are its own live predictions when it sends them. A Caltrain that hasn't left yet shows its timetable time.
- **BART trains are placed by their arrival times,** because BART doesn't share where they are. The other agencies report GPS positions.
- **Caltrain badges show the service:** CT• is Local, CT› is Limited and CT» is Express.
- **A faded vehicle hasn't reported for a few minutes.** On Market Street, a see-through one is underground or behind a building.
- **Trips use trains, cable cars and streetcars, with one transfer at most.** Buses are on the map but not in trip plans yet.
- **Walking routes follow the streets,** so they can miss a crossing, some stairs or a closure.
- **Live times need a connection.** Parts of the map you've already seen can still open without one.

## Run it yourself

You need Node 26. No account or token is needed to play back recorded data:

```sh
npm ci
npm run dev
```

Then open [a recorded trip on Market Street](http://localhost:5173/?fixture=1) or [the sample scene](http://localhost:5173/?fixture=sample).

For live data, copy `worker/.dev.vars.example` to `worker/.dev.vars` and add a [511 token](https://511.org/open-data/token). The copy has payment and sign-in switched off, so the map opens without an account. Keep that file out of Git. Then run `npm run build:web` and `npm run dev:worker`, and open the address it prints.

Before you send a change, read [Contributing](CONTRIBUTING.md) and run `npm run typecheck`, `npm test` and `npm run e2e`. The first time, run `npx playwright install chromium` before the last one.

## How it's built

| Folder | What's in it |
| --- | --- |
| [`web/`](web/) | The web page, in TypeScript and Canvas |
| [`ios/`](ios/README.md) | The iPhone app, in SwiftUI and SpriteKit |
| [`worker/`](worker/README.md) | The Cloudflare Worker that fetches live data once and shares it with everyone |
| [`shared/`](shared/) | Trip planning, map math and recordings used by all three |
| [`art/`](art/sf/README.md) | How the maps are drawn: [All SF](art/sf/README.md), [Market Street](art/pilot/CORRIDOR.md) and the [vehicles](art/draw_vehicles.py) |
| [`tools/`](tools/) | Scripts that turn schedules and street data into map data |

When a change to `main` passes its [checks](.github/workflows/ci.yml), the [website](.github/workflows/deploy.yml) updates by itself, and [TestFlight](.github/workflows/testflight.yml) does too if the iPhone app changed. The [App Store checklist](docs/APP_STORE.md) covers what's left before release.

## Credits and license

Transit data provided by [511.org](https://511.org) for Muni, Caltrain, Golden Gate Transit and SamTrans and by [BART](https://www.bart.gov/schedules/developers). Tiny Transit is independent of the transit agencies.

The maps use © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under the ODbL, plus elevation, building, street and aerial survey data from USGS, DataSF, NOAA, USDA and other sources. [Third-party notices](NOTICE.md) list the providers, terms and required attribution.

Copyright © 2026 Ethan Smith. The code is public to read, learn from and change. The [PolyForm Shield License 1.0.0](LICENSE) covers the project’s original code, documentation and artwork. In short, it allows any use except providing a product that competes with Tiny Transit or with another product the owner makes from this code; the license text decides. Third-party data and trademarks retain their own terms.

[Contributing](CONTRIBUTING.md) · [Report a security issue](SECURITY.md)
