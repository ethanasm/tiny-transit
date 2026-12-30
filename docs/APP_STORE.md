# Tiny Transit for iPhone

## Before sending to App Review

- [x] Publish [tinytransit@ethanasm.me](mailto:tinytransit@ethanasm.me) on
  [Support](../web/public/support.html) and [Privacy](../web/public/privacy.html).
  Check incoming delivery from a separate mailbox.
- [ ] Confirm the full [Support URL](https://tiny-transit.ethanasm.me/support)
  in App Store Connect and any additional contact details required by local law.
  See [Apple’s Support URL guidance](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/).
- [x] Verify the private contact name, email and international phone number
  under App Review Information. The [App Review contact workflow](../.github/workflows/app-review-contact.yml)
  saved and read them back on the draft iOS version on December 17, 2026.
  Look again when submitting 1.0.0.
- [ ] Verify the public [support](https://tiny-transit.ethanasm.me/support)
  and [privacy](https://tiny-transit.ethanasm.me/privacy) URLs from Settings
  on the signed TestFlight build. Check links, text sizes, VoiceOver, trip
  planning, stale or unavailable feeds and Live Activities on a real iPhone.
  Test allowing and denying location, editing the origin, resuming after
  backgrounding, and restoring a Market Street ride.
- [ ] Use VoiceOver to select a visible All SF station and change direction.
  Turn off Streetcar in Settings. Confirm that the F disappears from station
  announcements, arrivals and new trip options. Restore all services.
- [ ] In an All SF trip preview, choose **Track on Lock Screen**. Check the
  countdown to being at the station, to the train leaving and to getting off.
  Lock the phone before the train leaves and check that the Lock Screen
  switches to "Get off at" by itself, up to two or three minutes late.
  Advance and go back a step, then stop tracking. Check the Market Street
  boarding countdown separately. Test both with Live Activities allowed and denied.
  Trips follow their train while the app is open. There are no server push
  updates.
- [ ] On an iPhone Duo in Book mode, check the map and the station list or
  itinerary on opposite pages. Fold and unfold with a trip in progress.
- [ ] Select a train and a regional bus in All SF. Open line details, locate a
  stop and select a following vehicle when available. Check that vehicles
  ahead and in the opposite direction stay hidden. Stop lists cover the
  mapped line and can include stops skipped on a particular trip.
- [x] Add stop lists for Muni buses. They come from SFMTA's schedule feed
  ([#140](https://github.com/ethanasm/tiny-transit/pull/140), December 28, 2026).
  The KLM and LBUS substitute buses aren't in that feed and have none.
- [ ] Enter the [App Privacy](https://developer.apple.com/app-store/app-privacy-details/)
  answers in App Store Connect: Device ID (IP addresses), for App
  Functionality, linked to the user and not used for tracking. Ethan chose
  this on December 29, 2026. Cloudflare keeps sampled requests with IP
  addresses for up to 31 days on its Free plan, so they count as collected.
  The rate limit on `/api/` also counts by address; it is a rule on the
  Cloudflare zone, not in this repo. Nothing else is collected: location,
  searches, trips and preferences stay on the device, Web Analytics is off, and the
  Worker's own log lines hold no IP address or anything else about a visitor
  (`invocation_logs` is off; 15 events checked December 29, 2026). Once
  `AXIOM_TOKEN` is set, those lines also go to Axiom, which keeps them for 30
  days. They identify nobody, so the answers don't change.
  Keep the answers the same as the [policy](../web/public/privacy.html) and
  [privacy manifest](../ios/TinyTransit/PrivacyInfo.xcprivacy), and review them
  before adding analytics, accounts, ads or anything that sends a location.
- [ ] Answer the age rating questions in App Store Connect: No or None to all,
  which should give 4+. Apple requires the Shared Location and Dating and
  Relationships answers by January 12, 2027.
- [ ] After January 5, 2027, remove the policy's sentence about logs of requests
  made up to December 29, 2026. Those logs held IP addresses, approximate
  locations and other request details, and will have expired by then.
- [ ] Rebuild the Muni schedule data before it ends. The destinations and
  stops in `shared/data/static.json` and `shared/data/trip-index.json` come
  from a feed that ends January 29, 2027. Muni's next schedule starts
  January 30 and was not out on December 29, 2026. After that date, new trip
  numbers fall back to each route's usual destination, so short runs can be
  mislabeled. Give the build both schedules (see `tools/gtfs/build-static.ts`)
  so the change needs no release on the day.
- [ ] Refresh the All SF bus stops, whose feed ends January 15, 2027:
  `web/public/sf/bus.json`, `worker/src/sf-bus-stops.json` and
  `worker/src/sf-muni-stops.json`. Take the next schedule from 511,
  because SFMTA's public file runs weeks behind and `npm run check:feeds`
  can't see a newer one there. Don't wait for that check, which first warns on
  January 15. The [All SF guide](../art/sf/README.md) has the steps.
- [x] Add BART's next schedule. The trip names now cover the schedule in use
  until January 10, 2027 and the one that runs from January 11 to August 8.
- [ ] Confirm [content rights](../NOTICE.md), including transit provider terms,
  attribution and any permissions for marks. The [license](../LICENSE)
  covers original work only. Review the [BART agreement](https://www.bart.gov/schedules/developers/developer-license-agreement)
  and the registered [511 agreement](https://511.org/media/6658/show).
  Retain evidence of the linked 511 credit and send launch documentation
  to MTC within 30 days of launch under section 2(g).
- [ ] Confirm rights for [Golden Gate Transit and SamTrans](../NOTICE.md)
  route names, shapes, passenger stops and artwork. The SamTrans routes
  and stops on the map match the 511 schedule for November 15, 2026 to
  June 19, 2027 (checked December 28, 2026).
- [x] Verify live 511 reports for Golden Gate Transit, SamTrans and Caltrain.
  The live site returned vehicles from all three, each under three minutes
  old, on December 29, 2026.
- [x] Compare the [SamTrans filter icon](../web/public/sprites/sm_icon.svg) with
  the agency's logo. SamTrans uses its name over a red and a blue bar, which
  the icon doesn't resemble (checked December 29, 2026).
- [ ] Run the signed TestFlight build on an iPhone with iOS 26, the oldest
  version the app supports, as well as one with iOS 27. Start a Live Activity
  on both: no automated check looks at the Lock Screen.
- [ ] Review the [screenshots](#screenshots) against the release candidate.
  Retake all ten: the opening screen, trip screens, Live Activity, arrivals
  and Settings have changed since 0.40.0.
- [ ] When ready for 1.0.0, change all six `MARKETING_VERSION` values in the
  [Xcode project](../ios/TinyTransit.xcodeproj/project.pbxproj) in a dedicated PR.
  Use `chore(ios): prepare 1.0.0 for the App Store` as the PR and squash title.
  The prefix `chore(ios): release v` is reserved for automated bumps. Omit
  `[skip ci]` so the release runs.
  Check that `node scripts/bump-mobile-version.mjs --print` returns `1.0.0`.
  The [TestFlight workflow](../.github/workflows/testflight.yml) uses this version
  after merge and sets the build number automatically.
- [ ] For `me.ethanasm.tinytransit`, check the
  version, signing, app icon, age rating, countries, price, agreements and
  [export compliance](https://developer.apple.com/help/app-store-connect/manage-app-information/determine-and-upload-app-encryption-documentation/).
  Recheck the encryption declaration when dependencies or transport change.
  In App Store Connect, select the processed 1.0.0 build for the iOS version
  under Distribution. Submit for App Review separately after final checks.

## Store listing draft

| Field | Value |
| --- | --- |
| Name | Tiny Transit |
| Subtitle | San Francisco transit map |
| Category | Navigation |
| Keywords | train,bus,streetcar,subway,bay area,departure,arrival,market street,commute |
| Support URL | https://tiny-transit.ethanasm.me/support |
| Privacy policy | https://tiny-transit.ethanasm.me/privacy |
| Marketing URL | https://tiny-transit.ethanasm.me/ |
| Copyright | 2026 followed by the legal name of the rights holder. Confirm the public name before submission. |

### Description

Explore San Francisco on an illustrated map. Follow Muni Metro, buses,
streetcars and cable cars, see BART trains cross the city and find Caltrain
near the waterfront. Zoom in for Golden Gate Transit and SamTrans buses.
Choose agencies in Settings or narrow Muni to the vehicles you want to see.

Tap a station to see approaching trains, then choose
a direction to narrow the list.

Choose a starting point or use your location. Compare trips across San
Francisco by rail, streetcar and cable car. Preview your walks and rides
on the map before you leave. Switch to Market Street for a closer look
at departures between Castro and the Ferry Building.

Bus positions appear on the map. The planner does not route trips by bus.
Walking routes are approximate and vehicle reports can be delayed. BART
positions are estimated from arrival predictions. Tiny Transit is independent
of the transit agencies. Transit data comes from 511.org and BART.

### Screenshots

Upload the [ten simulator screenshots](https://github.com/ethanasm/tiny-transit/tree/pr-screenshots/154/app-store)
in order, for both sizes: 1320x2868 for the large Dynamic Island display and
1206x2622 for the medium one, which
[Apple requires](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/).
They were taken on December 29, 2026 from 0.40.0's code on iOS 26, with example
vehicles on All SF, recorded ones on Market Street with the recorded-data label
hidden, and the clock set to 9:41 (9:42 on the Lock Screen). Compare them with
the signed app first. To take them again after a visible change, start from the
temporary workflow in commit de5cbe7b of
[#154](https://github.com/ethanasm/tiny-transit/pull/154/commits) and restore
the full list of pictures from e831d01d.

### Notes for App Review

No account or location permission is required. The app opens in All SF.
Choose Where to? and select Church as the starting point and Ferry Building
as the destination. Choose a trip to preview the walk and ride. Close the
planner, select Church station and choose a direction. Live trains depend
on the time of day and current service.

In Settings, expand Muni under Vehicles and services and turn off Streetcar.
The F disappears from arrivals and new trip options on both maps. Switch to
Market Street for corridor departures. Use Show all to reset. Settings also
includes privacy, support and data credits.
