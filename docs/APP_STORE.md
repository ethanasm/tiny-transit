# Tiny Transit for iPhone and iPad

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
  and [privacy](https://tiny-transit.ethanasm.me/privacy) URLs from the account page
  on the signed TestFlight build. Check links, text sizes, trip planning,
  stale or unavailable feeds and Live Activities on a real iPhone. VoiceOver
  passed on Ethan's iPhone on December 30, 2026, except that nobody has tried
  these links or trip planning with it yet.
  Test allowing and denying location, editing the origin, resuming after
  backgrounding, and restoring a Market Street ride.
- [x] Use VoiceOver to select a visible All SF station and change direction.
  Turn off Streetcar in Settings. Confirm that the F disappears from station
  announcements. Ethan passed this on a real iPhone on December 30, 2026.
- [ ] With Streetcars off in the map menu, confirm that the F also disappears from
  arrivals and new trip options. Restore all services.
- [ ] Start an All SF trip and choose **Track on Lock Screen**. Check the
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
- [x] Add stop lists for Muni buses. They come from 511's Muni feed, which
  includes the KLM and LBUS substitute buses.
- [ ] Enter the [App Privacy](https://developer.apple.com/app-store/app-privacy-details/)
  answers in App Store Connect. Version 1.0.0 collects six things, all linked
  to the user and none used for tracking:

  | Data | Why | Purpose |
  | --- | --- | --- |
  | Device ID | IP addresses in Cloudflare's sampled requests (up to 31 days) and in the zone's rate limit. Ethan chose this answer on December 29, 2026 | App Functionality |
  | Email Address | From Google or Apple sign-in | App Functionality |
  | User ID | The account's ID, and RevenueCat's random one. The server also counts accounts every hour | App Functionality, Analytics |
  | Purchase History | The subscription. RevenueCat also shows totals of it | App Functionality, Analytics |
  | Coarse Location | RevenueCat works out the phone's country. The app never sends a position | App Functionality |
  | Product Interaction | One log line for each finished sign-in, except by test accounts: Google or Apple, website or app, and whether the account never has to pay. It names nobody, but its time can be matched to a session, so it counts as linked | Analytics |

  RevenueCat also gets the phone's model, the iOS version and when the app was
  last opened, as the policy says. The table leaves them out because
  [RevenueCat's guide to these answers](https://www.revenuecat.com/docs/platform-resources/apple-platform-resources/apple-app-privacy)
  doesn't ask for them.

  Position, searches and preferences stay on the device. So does a trip,
  unless the rider shares it: a ride link (`RIDE_LINKS`, on) keeps that
  ride's line, stops and times on the server until it ends. A screen paired
  with Metro Board (`METRO_BOARD`, on) is kept with the account: what kind it
  is, when it was paired and when it was last on. Lock Screen updates
  (`TRIP_UPDATES`, on) send a trip's rides too, once the rider says yes. **The table above is
  older than all three. Recheck it against the policy before submitting.** Web
  Analytics is off, and the Worker's log lines name nobody. Keep the answers
  the same as the [policy](../web/public/privacy.html) and
  [privacy manifest](../ios/TinyTransit/PrivacyInfo.xcprivacy), and review them
  before adding analytics, ads or anything that sends a location.
- [x] Answer the age rating questions in App Store Connect: No or None to all,
  which gave 4+ (saved December 31, 2026). Apple requires the Shared Location and Dating and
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
- [ ] Refresh the All SF bus stops, whose feed ends January 29, 2027:
  `web/public/sf/bus.json`, `worker/src/sf-bus-stops.json` and
  `worker/src/sf-muni-stops.json`. `npm run check:feeds` reports the next
  schedule once 511 has it. The [All SF guide](../art/sf/README.md) has the steps.
- [x] Add BART's next schedule. The trip names now cover the schedule in use
  until January 10, 2027 and the one that runs from January 11 to August 8.
- [ ] Confirm [content rights](../NOTICE.md), including transit provider terms,
  attribution and any permissions for marks. The [license](../LICENSE)
  covers original work only. Review the [BART agreement](https://www.bart.gov/schedules/developers/developer-license-agreement)
  and the registered [511 agreement](https://511.org/media/6658/show).
  The sources' own terms were read on December 30, 2026, except that USGS's page
  didn't load and Golden Gate Transit has none we could find. In the listing, use
  511's own credit, "Data provided by 511.org": section 5(c) allows its name in
  marketing only for the credit. OpenStreetMap's credit is readable on both maps
  without a tap since #219 and #220.
- [ ] Send MTC the launch documentation that section 2(g) of the 511 agreement
  wants within 30 days of launch: screenshots, the live address and proof of the
  linked 511 credit.
  The agreement doesn't say what counts as launch. The website was first deployed
  from this repository on December 12, 2026 and was open to everyone until
  December 30, so the safe date is January 11, 2027.
- [ ] Confirm rights for [Golden Gate Transit and SamTrans](../NOTICE.md)
  route names, shapes, passenger stops and artwork. Golden Gate's come from
  511 and are covered by its agreement, which doesn't warrant who owns the data. The SamTrans routes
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
- [ ] Review the [screenshots](#screenshots) against the release candidate, and
  upload them.
- [x] Set the app and both subscriptions to the United States only. Ethan chose
  a US launch, and App Store Connect showed it on December 30, 2026.
- [x] Keep "Tiny Transit: Live Metro Map" as the store name. Apple refused
  "Tiny Transit" on December 30, 2026 because another app uses it. The name
  under the icon and on the website is "Tiny Transit".
- [x] In App Store Connect, enter the subtitle and categories, rename the
  version to 1.0.0 to match the build, and stop offering the iPhone app on Macs
  and Apple Vision Pro, where nobody has tested it. Saved December 30, 2026.
- [x] Answer content rights in App Store
  Connect (saved December 31, 2026): yes, the app shows third-party content. [The notices](../NOTICE.md)
  say by what right: 511's agreement for Muni, Caltrain and Golden Gate Transit,
  and BART's and SamTrans' own licenses. The two rights items above stay open
  for what they say couldn't be read or confirmed.
- [x] In the 1.0.0 version, choose "Manually release this version". Saved
  December 30, 2026.
- [ ] Enter the description, keywords, addresses, copyright, screenshots and
  review notes from the [listing](#store-listing-draft). All but the screenshots
  and the review notes' sentence about test purchases were saved on
  December 30, 2026.
- [x] Set the app's download price to free. The subscription is bought inside it.
  Saved as $0.00 in App Store Connect on December 30, 2026.
- [ ] Leave Billing Grace Period off.
- [ ] Give each subscription a review screenshot of the plans screen. Add
  `tinytransit_monthly`, `tinytransit_yearly` and their group to the same
  submission as version 1.0.0:
  [Apple requires the first subscription to go with an app version](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-in-app-purchase).
- [x] Switch payment on at the live server before submitting (on since
  December 30, 2026). App Review sees the paywall only then. TestFlight and App Review purchases cost nothing and
  open the live map in the app, signed in or not. They don't open the website.
- [ ] Open the website to everyone before submitting, with the maintainer's
  yes.
- [x] Buy a subscription in the signed TestFlight build without signing in, and
  check that everything opens. Only then untick "Sign-in required" for App
  Review. Both done December 31, 2026.
- [ ] In the same build, restore the purchase, sign in with Apple, check that the
  live map stays open, and delete the account. Opening the website with the same
  account needs a real purchase.
- [ ] On the 1.0.0 build, start a subscription with an Apple account that has
  never bought Tiny Transit. Before paying, both the plans screen and Apple's
  sheet have to say 14 days free. A test purchase on December 31, 2026 (0.59.1)
  was charged at once, although both plans have the offer in App Store Connect,
  for the United States, with no end date.
- [ ] When ready for 1.0.0, change all six `MARKETING_VERSION` values in the
  [Xcode project](../ios/TinyTransit.xcodeproj/project.pbxproj) in a dedicated PR.
  Use `chore(ios): prepare 1.0.0 for the App Store` as the PR and squash title.
  The prefix `chore(ios): release v` is reserved for automated bumps. Omit
  `[skip ci]` so the release runs.
  In the same PR, make the [privacy manifest](../ios/TinyTransit/PrivacyInfo.xcprivacy)
  match the App Privacy table: add Product Interaction, and Analytics to User ID.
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
| Name | Tiny Transit: Live Metro Map |
| Subtitle | San Francisco buses and trains |
| Category | Navigation, then Travel |
| Keywords | streetcar,subway,cable car,transport,bay area,departure,arrival,schedule,trip planner,commute,rail |
| Support URL | https://tiny-transit.ethanasm.me/support |
| Privacy policy | https://tiny-transit.ethanasm.me/privacy |
| Marketing URL | https://tiny-transit.ethanasm.me/ |
| Copyright | 2026 Ethan Smith |

### Description

Explore San Francisco on an illustrated map. Follow Muni Metro, buses,
streetcars and cable cars, see BART trains cross the city and find Caltrain
near the waterfront. Zoom in for Golden Gate Transit and SamTrans buses.
Choose which services to show.

Tap a station to see approaching trains, then choose a direction to narrow the
list.

Choose a starting point or use your location. Compare trips across San
Francisco by rail, streetcar and cable car. Preview your walks and rides
on the map before you leave. Switch to Market Street for a closer look
at departures between Castro and the Ferry Building.

Bus positions appear on the map. Saved commutes can use Muni buses. Other
trips go by rail, streetcar and cable car.
Walking routes are approximate and vehicle reports can be delayed. BART
positions are estimated from arrival predictions. Tiny Transit is independent
of the transit agencies. Data provided by 511.org. More data comes from BART,
Caltrain and SamTrans.

The download is free. The live map needs a subscription: $1.99 a month or
$19.99 a year, after a 14-day free trial. Until you subscribe, you can explore
a recorded demo. One subscription works on iPhone and the website when you sign
in. Payment is charged to your Apple account when the trial ends. The
subscription renews at the same price unless you cancel at least 24 hours
before, in your Apple account's settings.

Terms of use: https://tiny-transit.ethanasm.me/terms
Privacy policy: https://tiny-transit.ethanasm.me/privacy

### Screenshots

Upload the [ten simulator screenshots](https://github.com/ethanasm/tiny-transit/tree/pr-screenshots/235/app-store)
in order, for both sizes: 1320x2868 for the large Dynamic Island display and
1206x2622 for the medium one, which
[Apple requires](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/).
They were taken on December 31, 2026 on iOS 26 from `main` at
[858b876](https://github.com/ethanasm/tiny-transit/commit/858b876b), with the
new design and map markers. All SF plays
back the recorded weekday morning in `web/public/demo/sf.json`, with three
example Caltrain trains added, and Market Street its recorded snapshot. The
clock is set to 9:41 and the recorded-data label is hidden. Compare them
with the signed app first. The same folder has the plans screen, for the review
screenshot that each subscription needs, and in `script` what took them all.

They show the home from before, so take them again with the new one. The app also runs on iPad now, and
App Store Connect then needs at least one 13-inch iPad screenshot: 2064x2752 or 2048x2732, or either
on its side. Once a version for iPad is out, an update can't take iPad support away.

To take them again after a visible change:

1. Start a new branch from `main` and copy `script/.github` into it.
2. In `store-shots.yml`, change the branch name to yours. Push. It needs one
   GitHub Mac for about an hour. Never merge the branch.
3. From the `store-shots` artifact take `home` as 01, `choices` 02, `wait` 03,
   `station` 05, `card` 06, `bart` 07, `exits` 08, `express` 09, `market` 10, and
   `plans` for the subscriptions. From `store-activity` take `lock-wait` as 04.
   Each name ending in `-2` is a second try.
4. Look at every picture, and save them without an alpha channel.

### Notes for App Review

The app opens on a welcome screen. "See the demo" plays a recorded demo, labeled
"Recorded demo, not live". Choose Try it free for 14 days, pick the monthly or
yearly plan and start the free trial with the Apple account on the phone. The
live map then opens. No Tiny
Transit account is needed to subscribe or to use any part of the app, and
location permission is optional. "Sign in" on the first screen is for people who
already have a subscription on their account.

After the purchase the app offers sign-in with Apple or Google. Its only use is
to open the same subscription on our website or a new phone. Not now skips it.
A test purchase, such as yours, opens the app but not the website.
Someone who signs in can delete their account on the account page: the person
button beside the search.

On the live map, tap Search stops or lines, choose Plan a trip and select Church as the starting point and
Ferry Building as the destination. Choose a trip to see the walk and ride, and
Start this trip to begin. The x ends it. Then search for Church, open it and choose a
direction. Live trains
depend on the time of day and current service in San Francisco.

The button at the top right opens the map menu. Turn off Streetcars there. The F
disappears from arrivals and new trip options on both maps. Use Show all to
reset. Choose Market Street in the same menu for corridor departures. The
account page has help, privacy, terms and data credits.
