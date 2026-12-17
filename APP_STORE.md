# Tiny Transit for iPhone

## Before sending to App Review

- [ ] **TODO — Create a dedicated public support email.** Add it to
  [Support](web/public/support.html) and [Privacy](web/public/privacy.html),
  test delivery and replies, and add a private contact for App Review in
  App Store Connect. Currently the pages link to public GitHub issues.
  Check [Apple’s Support URL guidance](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/).
- [ ] Verify the public [support](https://tiny-transit.ethanasm.me/support)
  and [privacy](https://tiny-transit.ethanasm.me/privacy) URLs from Settings
  on the signed TestFlight build. Check links, text sizes, VoiceOver, trip
  planning, stale or unavailable feeds and Live Activities on a real iPhone.
- [ ] Complete [App Privacy](https://developer.apple.com/app-store/app-privacy-details/)
  for the actual deployment. The app requests optional foreground location
  access for All SF and processes coordinates on the device. It has no sign-in
  or tracking SDK. It stores preferences and recent stops on the device and
  fetches shared transit feeds. Inspect Cloudflare request logging, IP and
  diagnostic data, retention, and any log exports before answering. Reconcile
  the answers with the [policy](web/public/privacy.html) and
  [privacy manifest](ios/TinyTransit/PrivacyInfo.xcprivacy). An empty
  collected-data array alone cannot answer the server-side questions.
- [ ] Confirm [content rights](NOTICE.md), including transit provider terms,
  attribution and any permissions for marks. The [MIT license](LICENSE)
  covers original work only. Review the [BART agreement](https://www.bart.gov/schedules/developers/developer-license-agreement)
  and the registered [511 agreement](https://511.org/media/6658/show).
  Retain evidence of the linked 511 credit and send launch documentation
  to MTC within 30 days of launch under section 2(g).
- [ ] Select the processed build for `me.ethanasm.tinytransit`. Check the
  version, signing, app icon, age rating, countries, price, agreements and
  [export compliance](https://developer.apple.com/help/app-store-connect/manage-app-information/determine-and-upload-app-encryption-documentation/).
  Recheck the encryption declaration when dependencies or transport change.
  TestFlight upload and public App Review are separate steps.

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
| Copyright | 2026 Ethan Smith |

### Description

Watch San Francisco’s trains, buses and streetcars move through an illustrated
map. Pick a stop and a destination to compare departures, then follow your
ride and see its next stops. Switch between day and night or let the map
follow the sun in San Francisco.

Tiny Transit covers the Market Street corridor and nearby routes. Vehicle
reports can be delayed. BART positions are estimated from arrival predictions.
Tiny Transit is an independent project. Transit data comes from 511.org and BART.

### Screenshots

Review [day](ios/screenshots/map-recorded.png) and [night](ios/screenshots/map-night.png)
at 1320 × 2868 on the [iPhone screenshot specification](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/).
They show recorded transit data. Check them against the shipping build before upload.

### Notes for App Review

No account or GPS access is required. The map opens in San Francisco regardless
of your location. In All SF, allow location to see your position, or choose
a starting point manually. On Market Street use Where to? to choose Powell and Embarcadero. Tap a vehicle
for its next stops. Live departures depend on the time of day and current service.
Settings includes privacy, support and data credits.
