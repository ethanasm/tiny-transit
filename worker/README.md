# The server

A Cloudflare Worker that asks 511 and BART where everything is, and answers the web page and the iPhone app.

The Worker and one Durable Object share upstream requests across visitors. The apps can poll more often than the transit agencies refresh their data. Both maps share one regional 511 vehicle request every three minutes while active. It preserves the operator prefix on regional bus routes and uses the next reserved request to check Caltrain directly if regional train reports are stale or missing.

## Endpoints

| Endpoint | Contents |
| --- | --- |
| `/api/static` | Market Street stops, route shapes and line styles |
| `/api/snapshot` | Corridor vehicles, trips and arrival predictions |
| `/api/health` | For uptime checks. Says whether each live feed is `ok`, `failing` (every fetch for 15 minutes failed) or `idle` (nobody has asked in 30 minutes). Answers 503 when the app fails or no feed works. One agency out, which includes a refused 511 token, is `"status":"degraded"` with a 200. It never calls 511 or BART. `idle` is true when nobody has asked for anything in 30 minutes, so old data is expected. Each feed has `lastGood`, `lastTry` (`ok` or `failed`) and `sourceTime`, the agency's own time on it. `calls511` counts the last hour's requests to 511, which allows 60, and 59 in a busy hour is normal. `others` has the regional vehicles and the service notices, which don't change `status`. `schedules` is the days left in each bundled schedule, and `revision` the commit that is running. |
| `/api/sf-vehicles?buses=1` | Citywide rail and bus reports with headings and destinations. Omit the query for rail only. `upcoming` has BART trains with times to list but no place on the map yet. `stale` says when Muni or BART data is behind. |
| `/api/sf-vehicles?buses=regional` | Golden Gate Transit and SamTrans positions with GPS coordinates and compass bearings for Market Street |
| `/api/public/snapshot`, `/api/public/sf-vehicles` | The same vehicles for the free map, with no arrival times at all. BART trains are marked `estimated`, since BART reports no positions |
| `/api/public/service` | Muni's and BART's service notices, BART's elevators that are out, and the Muni trips that are cancelled or skip stops. `known: false` means the list couldn't be read, is too old or was too long to keep whole, which isn't the same as no notices |
| `/api/bart-trains` | Needs a pass. How many cars each BART train has and how late it is, by trip id, and the departures BART has cancelled. A train that can't be told from another is left out. `known: false` means that BART couldn't be read, or that its two lists were made too far apart to match |
| `/api/muni-spacing` | Needs a pass, and no screen uses it yet. Muni vehicles that are late, bunched or followed by a gap, by trip id, from Muni's own predictions held against its schedule. Each has a `time`, when Muni last heard from its vehicle (of two, the one heard from longer ago), and `expires`, ten minutes later, when to stop showing it. The `time` and `expires` outside the lists are for `known`, and `known: false` means that too little of the service was in the feed or the schedule has ended, so empty lists say nothing. Even with `known: true`, something that is gone from a list may have ended or may only have gone without news, so a screen mustn't show it as over |
| `/api/city-context` | Needs a pass, and no screen uses it yet. The forecast for twelve neighborhoods, this hour and the next five. See [below](#neighborhood-weather) |
| `/api/ride` | Doesn't exist until `RIDE_LINKS` is `"on"`. A link to watch one vehicle on one trip. See [below](#ride-links) |
| `/api/trip-updates` | Doesn't exist until `TRIP_UPDATES` is `"on"`. Updates for the Lock Screen of an iPhone with a trip under way. See [below](#trip-updates) |

### Neighborhood weather

[`worker/src/context.ts`](src/context.ts) reads the National Weather Service's forecast grid, which is free and needs no key. Each neighborhood is a square about 2.5 km wide with a forecast of its own. They are forecasts, not readings, and a screen has to say so. Each has °F, wind, cloud, humidity, visibility and whether any fog is forecast, by the hour. `null` means that the forecast doesn't say.

The Weather Service is asked only while someone asks here, every 15 minutes at most, and sends the whole forecast only when it has changed. So an app needs to ask no more often than that. If it can't be reached, the last forecast stays until `expires`: three hours after we last checked it or a day after it was made, whichever is sooner. After that `hours` is empty. An app stops showing one at `expires` by itself, and [`shared/src/city-weather.ts`](../shared/src/city-weather.ts) does that and finds the neighborhood of a place. In `/api/health`, `weather` says how many neighborhoods have a forecast, and doesn't change `status`.

If the log has `feed_error` for `weather` with `square moved`, the grid was redrawn: look each neighborhood up again at `api.weather.gov/points/{lat},{lon}`.

### Late and bunched Muni vehicles

[`worker/src/muni-spacing.ts`](src/muni-spacing.ts) reads each set of Muni predictions that the map fetches anyway, so it costs no extra request. Something is told only once it has been seen twice, with news of its own vehicle, or of both, at least a minute apart. News of another vehicle neither confirms it nor makes it last longer, and a vehicle whose predictions have no time of their own is left out. If a trip changes vehicles, it has to be seen twice again. It counts as:

- **Late:** five minutes or more behind schedule at the next stop, until it is under four.
- **Bunched:** under 35% of the scheduled time behind the vehicle in front, until it is half.
- **Gap:** over 175% of the scheduled time, and at least four minutes more than it, until it is 150%.

The scheduled time is the one between that trip and the trip before it at the same stop, so services that are meant to come in pairs aren't bunched. If a trip that may come inside a gap, by the schedule or the predictions, or was due up to 15 minutes before it, is neither reported nor cancelled, nothing is said, as it may well be running. These are forecasts of spacing, not proof that a trip didn't run. The limits are starting values, and the plan asks for a check against a weekday rush hour before a screen shows them.

The schedule is [`worker/src/muni-schedule.json`](src/muni-schedule.json), made by `tools/city/muni_schedule.py`. Once its last day has passed, `known` is false.

### Cancelled Muni buses

With `buses=1`, `/api/sf-vehicles` also has `cancelled` when Muni's trip updates say that buses due out now or in the next two hours won't run. The trip planner's timetable has no trip ids, so [`worker/src/muni-cancelled.ts`](src/muni-cancelled.ts) finds each trip in `muni-schedule.json` and sends its line, direction, first and last time, which are the same in the timetable. An app hands it to the planner with `setCancelled`, which no screen does yet. It costs no extra request. Without `cancelled`, nobody says that every bus runs: Muni may not have said so, or its list may be old. In the recorded feeds so far it has never cancelled a trip.

### The free map's data

The `/api/public/` addresses need a pass like the others until `PUBLIC_MAP` is `"on"` in [`wrangler.jsonc`](wrangler.jsonc), which needs the maintainer's yes. [`worker/src/public-data.ts`](src/public-data.ts) copies named fields only, so a new field stays out of the free answers until someone adds it there. Everyone at one Cloudflare location shares an answer for five seconds. `/api/snapshot` and `/api/sf-vehicles` always need a pass: installed iPhone apps ask for one only after a 402, so an answer without times there would leave their subscribers without times.

Muni's notices come from 511 every 20 minutes and BART's from BART every 2, and only while someone has asked for `/api/public/service` in the past hour. Train lengths and elevators come from BART's older API every 30 and 60 seconds while someone asks, with the `BART_API_KEY` secret or else the key BART prints for everyone, and are kept in memory only. To make room in 511's 60 requests an hour, the other 511 feeds then slow down a little ([`worker/src/budget.ts`](src/budget.ts)).

### Ride links

[`worker/src/share.ts`](src/share.ts) makes a link that lets anyone watch one Muni vehicle or BART train until it gets to the rider's stop. The trip under way on the website's new home (`/?home=new`) makes them. `RIDE_LINKS` in [`wrangler.jsonc`](wrangler.jsonc) switches it on, with migration 0008 in the live database and [the privacy policy](../web/public/privacy.html) saying what is kept.

| Request to `/api/ride` | Answer |
| --- | --- |
| `POST` with a session or an App Store record, as `/api/pass` takes them (a browser's cookie and origin, or the app's session in `authorization`, or `transaction` in the body), and `{"vehicle":"muni:2004","line":"N","direction":1,"stop":"Powell"}`, where `stop` is the name on the map. `direction` is for Muni only. For a bus, `stopIndex`, the stop's place in its line's list, tells two stops of one name apart | 201 with `link`, `key` and `expiresAt`. 409 when that vehicle isn't on its way there on that line, and 429 with ten links open already |
| `GET` with the header `ride-token: <link>` | 200 with the `line`, the `stop`, the `vehicle` as the free map has it and `state`: `live`, `coming` with no vehicle for a BART train that isn't on the map yet, or `unavailable` with no vehicle when it isn't known to be on that trip. `stale` says that the agency's positions are behind. `way` is how far it has come: `done`, a share of the way to the stop, and `from`, the first stop that its trip makes in the city, or null when that isn't known. It is the same for everyone on that trip, so it doesn't say where the rider got on. There are no arrival times. 410 once the link has ended, with `"error":"arrived"` for whoever asked as the vehicle came and `"ended"` from then on |
| `DELETE` with the header `ride-key: <key>` | Ends the link. Needs no subscription. 410 when it had already ended |

- **A link is for one trip.** When the vehicle starts another trip, or another vehicle takes this one over, the answer is `unavailable`. Caltrain, Golden Gate Transit and SamTrans aren't covered, since we keep no trip or arrival times for them.
- **Its page** is `/r#<link>`, from [`web/r.html`](../web/r.html). The link is after the `#`, which browsers don't send. While `RIDE_LINKS` is off the page is a 404 like any other.
- **It ends** when the vehicle has been at the stop, when the key is used, after two hours, or when the account that made it is deleted. Its row is then deleted, when it is next asked for or within the hour, so an ended link and one that never was both get a 410. A Muni vehicle says which stop of its trip it is at or on its way to, and that decides. Otherwise arrival goes by the agency's predictions: the stop is gone from them, which for Muni can take four minutes more, or there is no word of the trip and the last expected time is five minutes past. A Muni vehicle that is heard from without naming a trip, as some do for a while in the middle of one, is not shown, and the link stays open until it takes up that trip or another, leaves Muni's feed with the stop five minutes overdue, or the two hours are over. While the predictions themselves are missing, a vehicle that should be there by now is no longer shown, and the link waits for them. [`worker/scripts/replay-rides.ts`](scripts/replay-rides.ts) checks this on recorded feeds.
- **Whoever watches learns nothing about the rider** but the stop. The table has the vehicle, trip, line, stop and times, hashes of the link and its key, and a keyed hash of the account or App Store subscription that made it, which is only there to count them. Watching gives no account or phone position either.
- **The link must stay out of addresses and logs.** Cloudflare keeps a sample of the addresses asked for, so the link travels in a header. The page that opens it should have it after a `#`, which browsers don't send.
- **The limits** are 10 open links for one subscriber and 1,000 in all. A pass won't do for making a link, since it says nothing about whose it is.
- **It costs no extra 511 requests** beyond the usual limit: someone watching counts like someone with the map open.

To undo it, take out `RIDE_LINKS`: every link stops working at once. The hourly clean-up still deletes the rows as their time runs out, and `DELETE FROM ride_links` removes them sooner. Versions from before it work with the table there.

### Metro Board

[`worker/src/board.ts`](src/board.ts) lets a TV, tablet or computer show the live map on someone's subscription without being signed in. The screen shows a six-digit code, and the subscriber types it in and confirms the screen where they are signed in. The pages are `/?board` and `/?board=pair`, also reached from the account. `METRO_BOARD` in [`wrangler.jsonc`](wrangler.jsonc) switches it on, with migration 0009 in the live database and [the privacy policy](../web/public/privacy.html) saying what is kept. A screen that is signed in itself doesn't need any of this. The screen's side of it is [`web/src/data/board.ts`](../web/src/data/board.ts).

| Request | From | Answer |
| --- | --- | --- |
| `POST /api/board/pair` with `{"kind":"tv"}`, or `tablet`, `computer` or `phone` | Screen | 201 with the `code` to show, a `key` to keep, `expiresAt`, `lasts`, the seconds until then, and `ask`, the seconds between the next requests. 429 with five codes open from one address. Renew a code that ran out twice at most, and then wait for someone to touch the screen |
| `POST /api/board/session` with the header `board-key: <key>` | Screen | 202 with the next `ask` and `lasts` while nobody has confirmed it, then 201 with a `token`, once. 410 when the code has run out or the key was used |
| `GET /api/board` with the header `board-token: <token>` | Screen | 200 with `city`, which is what `/api/sf-vehicles?buses=1` gives, and `refresh`, the seconds until the next read. 401 once it was removed, so pair again. 402 while there is no subscription, so keep the token and ask again later |
| `DELETE /api/board` with the same header | Screen | Ends its session |
| `POST /api/board/find` with `{"code":"482917"}` | Subscriber | 200 with the screen's `id`, `kind` and `startedAt`, to show before confirming. 404 for no such code, 429 after ten tries in 15 minutes, 402 without a subscription |
| `POST /api/board/confirm` with `{"id":"…"}` | Subscriber | 200. 409 with five screens already, 410 when the code ran out or someone else confirmed it, 402 without a subscription |
| `GET /api/board/displays` | Subscriber | 200 with `displays`: each one's `id`, `kind`, `pairedAt` and `seenAt`, to the hour |
| `POST /api/board/remove` with `{"id":"…"}` | Subscriber | Ends that screen's session at once |

- **The subscriber's requests** take the website's session cookie or the iPhone app's session in `Authorization`. A pass isn't enough, because it doesn't say whose it is. Someone who subscribed on iPhone and never signed in has to sign in first.
- **A code** lasts ten minutes, or a minute more once confirmed, and works once. It opens nothing by itself: the session goes to whoever has the key, which never leaves the screen.
- **A session** opens `GET /api/board` and nothing else. The subscription is looked up again every hour. It ends when it is removed, when the account is deleted, or after 30 days without the screen. One that is never used ends after ten minutes.
- **The limits** are five codes open from one address, 50 in all, five screens for one person and 20 in all. A screen that is always on makes 960 requests a day, so 20 take 19% of the Free plan's 100,000. Raise that one only with a bigger plan. With none left, the address with the most gives one up to one that has at least two fewer, so it takes 50 addresses (networks, for IPv6) to keep everyone else out. That logs `board_codes_full`, and the screens already paired carry on.
- **The tables** hold hashes of the codes, keys, tokens and addresses, never the things themselves. Codes and their addresses' hashes are deleted within the hour after they run out.
- **A read every 90 seconds** shows a screen that is alone Muni as fresh as one every 45 would: its positions are fetched every 150 seconds and its predictions every 240, and the read waits for both, usually a second at most. BART's data is 45 seconds old on average, not 22. While others use the map, Muni's is about 30 seconds older as well, and its positions can be up to 240 seconds old just before a read.
- **It costs no extra 511 requests** beyond the usual limit, but a screen that is always on keeps the feeds running day and night.

To undo it, take out `METRO_BOARD`: every screen stops at its next read. The hourly clean-up still deletes the screens 30 days after they were last on. `DELETE FROM board_displays` also ends the sessions for good. Versions from before it work with the tables there.

### Trip updates

[`worker/src/trip-push.ts`](src/trip-push.ts) sends updates to the Live Activity of an All SF trip that a subscriber started, while the iPhone is locked. `TRIP_UPDATES` in [`wrangler.jsonc`](wrangler.jsonc) switches it on. Apple's push key is in place: its ID is `APNS_KEY_ID` there, and the `APNS_PRIVATE_KEY` secret holds its `.p8` file. [The privacy policy](../web/public/privacy.html) says what is kept. The iPhone app asks riders at each trip, while `ActivityPush.available` is true.

| Request | Answer |
| --- | --- |
| `PUT /api/trip-updates` with the header `trip-key` (43 characters that the phone makes up for the trip) and the trip | 200 with `expiresAt`. Sent again with the same key when the token or the trip changes, it takes the place of the one before. 400 when it isn't a trip, 401 or 402 without a session or a subscription, 429 with three trips already, 503 when it is full |
| `DELETE /api/trip-updates` with the same header | Ends the updates. It needs no session |

The body has the activity's push `token` in lower-case hex, `sandbox` for a build that Xcode put on the phone, `skew` (the seconds that the phone's clock is ahead of the server's), `legs`, `step` and `aboard` from the planner's trip, `on` when riders said that they are on the train, `underway` once they have set off, and `badges`, how the app draws each line. Someone who never signed in sends `transaction`, as for a pass.

- **The phone never depends on it.** The card counts down and turns to the next part by itself, with no signal. An update corrects it, and one that never arrives leaves it as it was.
- **What is sent:** a different next step or a time that moved by a minute or more. Within 15 minutes of what it is about, or for a different step, it has Apple's high priority, which Apple limits. The rest go at low priority. After 40 updates a trip gets only what the rider acts on, all at low priority. Nothing is sent from data that is behind. The trip is over a minute after a train is known to have arrived, and otherwise ten minutes after its arrival. One whose train never comes into sight ends ten minutes after the arrival first guessed.
- **What is kept,** in the Durable Object and not in D1: the token, hashes of the key and of the account, and the trip's stations, lines and times. Where the first walk starts, where the last one ends and every path are dropped as they come in. It is deleted when the trip ends, when the phone says so, when the card is gone, when the account is deleted, and after three hours or when the subscription runs out. Logs have counts and Apple's reasons only.
- **The limits** are three trips for one subscriber and 200 in all, at 40 updates a look. It logs `limit.warning` at 160 and `trip_updates_full` when it is full.
- **It looks every 30 seconds** while there is a trip, and keeps the feeds running for it, within the usual limit on requests to 511. With no trip it does nothing.
- **All SF trips by train only.** Market Street rides and trips with a bus get none.

[`worker/src/trip-card.ts`](src/trip-card.ts) writes the card, in the same words as `CityActivity.swift`. After changing either, run `npm run golden` and the iPhone tests. Apple's server takes HTTP/2 only: after changing how the Worker reaches it, look for `trip_updates.pushed` with `sent` above 0 in the log of a real trip. `gone` without `sent` means that Apple refused the address, as for the wrong environment. To undo it, take out `TRIP_UPDATES`: what is kept is deleted within a minute.

## Accounts and subscriptions

Google and Apple sign-in is in [`worker/src/accounts/`](src/accounts/), with its D1 tables in [`worker/migrations/`](migrations/). Subscriptions, sold by Stripe on the web and Apple on iPhone and recorded by RevenueCat, are in [`worker/src/billing/`](src/billing/), along with the pass that opens the live data to subscribers. In live mode a test purchase from TestFlight or App Review opens the app, through the record Apple signed, but never the account, because RevenueCat can list ones that nobody verified. The prices and the countries the website sells in are in [`shared/src/prices.ts`](../shared/src/prices.ts), and checkout refuses to start unless Stripe's price says exactly the same. In the EU and the UK a subscriber can withdraw within 14 days and gets the last payment back. The emails the law asks for there go through Resend ([`worker/src/billing/emails.ts`](src/billing/emails.ts)), and without a `RESEND_API_KEY` the website doesn't sell there for real money. The iPhone app uses the same accounts, with its session in a header instead of a cookie. It all runs in live mode, behind a closed door: until `SITE_OPEN` is `"on"` in [`wrangler.jsonc`](wrangler.jsonc), visitors get [a page saying it isn't open yet](../web/public/closed.html) from [`worker/src/front-door.ts`](src/front-door.ts), only the people in the `FREE_PEOPLE` and `SIGN_IN_PEOPLE` secrets can sign in, and checkout refuses. `FREE_PEOPLE` is a comma-separated list of email addresses that use the app for free, before and after opening. Each has to be a Gmail or Google Workspace address used with Google, or the real address shared with Apple. `SIGN_IN_PEOPLE` is written the same way, isn't required, and is for trying a subscription on iPhone before opening: they get nothing free, and the website sells them nothing. Leave it set after opening: it also keeps their sign-ins out of the count. A missing or broken list lets nobody in. To stop selling after opening, set `WEB_SALES` to `"off"` instead of closing the site: subscribers keep their access, sign-in, billing page and refunds. Never write the addresses in this repository. Without a `BILLING_MODE` setting, `/api/account`, `/api/auth/*`, `/api/billing/*` and `/api/pass` don't exist, and the live data is open to everyone. Once open, the page follows the server: when it is turned away it plays a recorded demo ([`web/public/demo/sf.json`](../web/public/demo/sf.json), made by `npm run record:demo`) and offers sign-in and a subscription ([`web/src/ui/account.ts`](../web/src/ui/account.ts)).

### Database changes

After adding a file to `worker/migrations/`, run `npx wrangler d1 migrations apply ACCOUNTS --remote -c worker/wrangler.jsonc` for the live database. The deploy doesn't do it.

## Logs

In production the Worker also sends its logs to [Axiom](https://axiom.co) when the `AXIOM_TOKEN` secret is set. Without it, logs go to the console only. Once an hour it logs `users.stats`: how many accounts there are, how many are new, on trial and paying. Only counts, and not the iPhone subscribers who never signed in, whom only RevenueCat sees. `revision` on that line is the commit that is running. Once a day, in the 16:00 UTC hour, it logs `feeds.daily`: the state of each feed, the requests made to 511, the most late, bunched and widely spaced Muni vehicles told at once that day (`muni_spacing`), the most Muni trips that were cancelled or skipped stops at once and how many of the cancelled ones its schedule doesn't have or were already over (`muni_changes`, with `cut` when there were more than we keep) and the days left in each bundled schedule, with `alert: "action"` when Muni's, BART's or Caltrain's has 21 or 7 days left or ended the day before. Each finished sign-in logs `auth.signin` with its `provider` (`google` or `apple`), `platform` (`web` or `app`) and `free`, whether the account never has to pay, and nothing about whose it is. `free` is left out when nobody can say. That line goes to Axiom only, never to the console (so without the secret it goes nowhere), because Cloudflare stores the request next to a console line. Cloudflare also leaves the query out of the addresses it stores (`redact_query_string`), since a sign-in comes back with a one-time code there. Sign-ins by the accounts in the `SIGN_IN_PEOPLE` secret, which are for testing, log nothing, before and after opening.
