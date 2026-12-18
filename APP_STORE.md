# Tiny Transit for iPhone

## Before sending to App Review

- [x] Publish [tinytransit@ethanasm.me](mailto:tinytransit@ethanasm.me) on
  [Support](web/public/support.html) and [Privacy](web/public/privacy.html).
  Test delivery and replies from a separate mailbox.
- [ ] Confirm the full [Support URL](https://tiny-transit.ethanasm.me/support)
  in App Store Connect and any additional contact details required by local law.
  See [Apple’s Support URL guidance](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/).
- [ ] Verify the private contact name, email and international phone number
  under App Review Information for the iOS version being submitted.
- [ ] Verify the public [support](https://tiny-transit.ethanasm.me/support)
  and [privacy](https://tiny-transit.ethanasm.me/privacy) URLs from Settings
  on the signed TestFlight build. Check links, text sizes, VoiceOver, trip
  planning, stale or unavailable feeds and Live Activities on a real iPhone.
  Test allowing and denying location, editing the origin, resuming after
  backgrounding, and restoring a Market Street ride. Check that VoiceOver
  users can reach station arrivals and direction controls. The map draws
  stations together without individual VoiceOver targets.
- [ ] Complete [App Privacy](https://developer.apple.com/app-store/app-privacy-details/)
  for the actual deployment. The app requests optional foreground location
  access for All SF and processes coordinates on the device. It has no sign-in
  or tracking SDK. It stores preferences and recent stops on the device and
  fetches shared transit feeds. The [Worker configuration](worker/wrangler.jsonc) enables observability.
  Inspect Cloudflare request logging, IP and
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
- [ ] Confirm redistribution rights for the [Golden Gate Transit and SamTrans route shapes](NOTICE.md)
  and review the agencies’ terms for names and artwork. The available SamTrans
  schedule ended November 14, 2026. Tiny Transit uses its route names and
  geometry only. Check for updated shapes and verify live 511 regional reports
  for both bus operators and Caltrain on the deployed Worker.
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

Lead with All SF, then show a trip preview, Muni and BART station directions,
Caltrain services and agency filters. The older [day](ios/screenshots/map-recorded.png)
and [night](ios/screenshots/map-night.png) images predate the new default.
Capture the final signed interface at a [supported iPhone size](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/)
such as 1320 × 2868. Verify the map credits and service labels before upload.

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
