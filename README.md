# Tiny Transit

**See San Francisco's trains and buses moving on an illustrated map.** Find out what's coming, when to leave for it and which one to board.

**[tiny-transit.ethanasm.me](https://tiny-transit.ethanasm.me)** · [About](https://tiny-transit.ethanasm.me/about) · [Support](https://tiny-transit.ethanasm.me/support) · [Privacy](https://tiny-transit.ethanasm.me/privacy)

[![The front page, "See your train coming", with trains and buses as moving lights across a dark map of the city](web/screenshots/landing.webp)](https://tiny-transit.ethanasm.me)

It covers Muni, BART, Caltrain, Golden Gate Transit and SamTrans, in your browser and in an iPhone app. Both are still being tested, so for now only invited people can sign in to the website, and the app isn't on the App Store. You can [run it yourself](#run-it-yourself) with recorded trains.

## What you can do

![The website on a computer, with nearby stops and a saved commute beside a map of the trains and buses around you](web/screenshots/home.webp)

| See what's near you | Follow a train or bus | Plan a trip | Ride at night |
| --- | --- | --- | --- |
| <img src="web/screenshots/nearby.webp" alt="Stops near Haight and Pierce, each with its next buses and when to leave, under a saved commute with a Start button" width="190"> | <img src="web/screenshots/line.webp" alt="An N train with its line lit in blue and the time it reaches each stop" width="190"> | <img src="web/screenshots/trip.webp" alt="A trip to Embarcadero with one transfer, three minutes to spare and its route on the map" width="190"> | <img src="web/screenshots/night-phone.webp" alt="The same nearby stops with the map, list and buttons dark" width="190"> |
| Share your location and the map opens around you, with the closest stops and when to leave for them. | Tap one to light up its line and see when it reaches every stop. | Trips use trains and Muni buses, and say when to leave, where to change and whether that's tight. | The map turns dark by itself after sunset, or whenever you like. |

It works on a big screen too:

| A train and its stops | The night map |
| --- | --- |
| ![An N train on a computer, its line lit across the map and its stops listed with times](web/screenshots/line-desktop.webp) | ![The night map on a computer, with trains and buses around Haight and Pierce](web/screenshots/night.webp) |

- **Follow your trip.** Start one and it tells you where to board, when to get off and where to change.
- **Save a commute** and the next trip is waiting at the top of the page, ready to start.
- **Share your ride.** Anyone you send the link to can watch your Muni vehicle or BART train until it reaches your stop.
- **Check for trouble.** See Muni's and BART's service notices, canceled trips, skipped stops, and BART elevators that are out.
- **Zoom in** for cable cars and streetcars, then buses, then station entrances.
- **Pick what's on the map.** The map menu has a switch for each service.
- **Learn the shapes:** Muni Metro is a circle, BART a square, Caltrain a pill, a bus a rounded rectangle, a streetcar a diamond and a cable car a dome.

### Put it on a big screen

**Metro Board** turns a TV, tablet or spare computer into a departure board over the moving map. Open [`/?board`](https://tiny-transit.ethanasm.me/?board) on that screen. Then, where you're signed in, pick **Pair a display** in your account and type the code.

![Metro Board showing the next trains at Embarcadero over the map, with a large clock](web/screenshots/metro-board.webp)

### On your iPhone

The new home screen, pictured here, reaches testers with the first TestFlight build after version 0.74, for iPhone and iPad. **Plan a trip** there doesn't offer buses yet. During a trip, the Lock Screen counts down to when you need to be at the station.

| See what's near you | Follow a train or bus | Count down on the Lock Screen |
| --- | --- | --- |
| <img src="docs/screenshots/iphone-home.webp" alt="The iPhone app's new home screen, with nearby stops, their next buses and when to leave" width="260"> | <img src="docs/screenshots/iphone-line.webp" alt="An N train on iPhone, with the time it reaches each stop" width="260"> | <img src="docs/screenshots/iphone-lock-screen.webp" alt="The Lock Screen counting down three minutes until the N leaves, with where to get off and when" width="260"> |

### Market Street, up close

Pick **Market Street** in the map menu for a detailed view from Castro to the Ferry Building. Slide along it to see what's leaving each station, including the trains running underground.

![Market Street at night around Embarcadero, with departures beside it and the Ferry Building below](web/screenshots/market-street.webp)

All the pictures here play back recorded trains.

## Good to know

- **“~” or “estimated” means a time is approximate.** That's every BART time, and any time we had to work out from a vehicle's position. Muni's are its own live predictions when it sends them. A Caltrain that hasn't left yet shows its timetable time. “Scheduled” in a list of departures is a timetable time. On the Market Street map, it means the train or bus hasn't started that run yet; the time still comes from Muni.
- **BART trains are placed by their arrival times,** because BART doesn't share where they are. The other agencies report GPS positions.
- **Caltrain badges show the service:** CT• is Local, CT› is Limited and CT» is Express.
- **A faded vehicle hasn't reported for a few minutes.** On Market Street, a see-through one is underground or behind a building.
- **Trips have one transfer at most,** and use Muni's buses but not Golden Gate Transit's or SamTrans's. Those two are on the map without stop times.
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
