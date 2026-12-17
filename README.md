# Tiny Transit

Watch buses, cable cars and trains move through an illustrated San Francisco. Check the next departure on Market Street or zoom out to follow a line across the city.

**[Open Tiny Transit](https://tiny-transit.ethanasm.me)** · [Build for iPhone](ios/README.md) · [Support](https://tiny-transit.ethanasm.me/support) · [Privacy](https://tiny-transit.ethanasm.me/privacy)

![Market Street at night, with departures from Embarcadero and the Ferry Building beside the bay](web/screenshots/market-night.webp)

## Two ways to explore San Francisco

**Market Street** opens at Embarcadero, with the Ferry Building in view. Drag the slider toward Castro to check departures along the corridor. The next ride appears first, with its destination in bold and the route and boarding location underneath. Choose **Where to?** to find a ride, or tap a vehicle to see where it’s going. On iPhone, a Live Activity can keep the ride on your Lock Screen.

**All SF** shows the city north up, from Ocean Beach to the bay. Start with Muni Metro, BART and Caltrain stations. Colored route badges identify vehicles even when the whole city fits on screen. Station names move clear of the tracks. In crowded areas, zoom in to see more names and badges. Zoom in to see buses and larger direction arrows. At street level, thin red lines trace bus routes and smaller stops get names. At wide zooms, vehicles match the colors in the legend. The pointed end shows which way they’re going, and small rings pulse around recent reports. With Reduce Motion on, the rings stay still.

Tap a station for its lines. Tap a vehicle to see its destination and last update. The map hides other route lines so you can trace the whole trip. Zoom out or fit the city to keep tracking the vehicle as a pulsing gold dot, even when other buses disappear. Close the card to bring back the network.

| Market Street · mobile web | All SF · iPhone | Caltrain · mobile web |
| --- | --- | --- |
| ![Daytime view of Embarcadero with the Market Street slider](web/screenshots/market-day.webp) | ![Muni buses and rail lines around Powell on the iPhone map](ios/screenshots/all-sf.webp) | ![A seven-car Caltrain on the city map](web/screenshots/caltrain.webp) |

These screenshots use recorded and sample transit data. The live map follows San Francisco time for daylight and night lighting. You can also choose either appearance yourself.

## Reading the map

- **Muni and Caltrain** report GPS positions. Vehicles move between reports along their routes. An older report fades after three minutes, and a vehicle may pause while it waits for a fresh position.
- **BART** positions are estimates based on arrival predictions. Market Street marks estimates with a dashed vehicle outline. All SF marks them in the vehicle card. Train lengths are illustrative.
- **On Market Street**, a see-through vehicle is underground or behind a building. The small cars in the background are simulated traffic.
- **Offline**, the installed web app can reuse previously viewed tiles. The iPhone app includes an overview of San Francisco. Detailed tiles load as you zoom, and live reports require a connection.

## Run locally

Use Node 26, as specified in [`.nvmrc`](.nvmrc). From the repository root, run

```sh
npm ci
npm run dev
```

Open [the recorded Market Street trip](http://localhost:5173/?fixture=1) or [the sample scene](http://localhost:5173/?fixture=sample). Both work without an API token. Fixture mode turns off live polling, including the All SF vehicle feed.

For live data, copy `worker/.dev.vars.example` to `worker/.dev.vars` and set `API_511_TOKEN` there. Keep the token out of source control. Run `npm run build:web` followed by `npm run dev:worker` and open the local URL that Wrangler prints. The Worker serves the built web app and its API together.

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

A [Cloudflare Worker](worker/) and one Durable Object share upstream requests across visitors. The apps can poll more often than the transit agencies refresh their data.

| Endpoint | Contents |
| --- | --- |
| `/api/static` | Market Street stops, route shapes and line styles |
| `/api/snapshot` | Corridor vehicles, trips and arrival predictions |
| `/api/sf-vehicles?buses=1` | Citywide rail and bus reports with headings and destinations. Omit the query for rail only. |

The [shared code](shared/) handles feed decoding, projection and trip logic. The [build tools](tools/) generate schedule and street data. See the [Market Street renderer](art/pilot/CORRIDOR.md), [All SF terrain and tile pipeline](art/sf/README.md) and [vehicle drawings](art/draw_vehicles.py) to rebuild the artwork.

After [CI](.github/workflows/ci.yml) passes on `main`, the [web workflow](.github/workflows/deploy.yml) deploys the Worker and site. Changes to the iPhone app or its bundled data also trigger the [TestFlight workflow](.github/workflows/testflight.yml). See the [App Store checklist](APP_STORE.md) for release preparation.

## Credits and license

Transit data provided by [511.org](https://511.org) for Muni and Caltrain and by [BART](https://www.bart.gov/schedules/developers). Tiny Transit is independent of the transit agencies.

The maps use © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under the ODbL, plus elevation, building, street and aerial survey data from USGS, DataSF, NOAA, USDA and other sources. [Third-party notices](NOTICE.md) list the providers, terms and required attribution.

Copyright © 2026 Ethan Smith. The [MIT License](LICENSE) covers the project’s original code, documentation and artwork. Third-party data and trademarks retain their own terms.

[Contributing](CONTRIBUTING.md) · [Report a security issue](SECURITY.md)
