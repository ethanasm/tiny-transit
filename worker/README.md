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
| `/api/muni-spacing` | Needs a pass, and no screen uses it yet. Muni vehicles that are late, bunched or followed by a gap, by trip id, from Muni's own predictions held against its schedule. `expires` says when to stop showing it. `known: false` means that too little of the service was in the feed or the schedule has ended, so empty lists say nothing |

### Late and bunched Muni vehicles

[`worker/src/muni-spacing.ts`](src/muni-spacing.ts) reads each set of Muni predictions that the map fetches anyway, so it costs no extra request. Something is told only once two different feeds in a row have shown it:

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

## Accounts and subscriptions

Google and Apple sign-in is in [`worker/src/accounts/`](src/accounts/), with its D1 tables in [`worker/migrations/`](migrations/). Subscriptions, sold by Stripe on the web and Apple on iPhone and recorded by RevenueCat, are in [`worker/src/billing/`](src/billing/), along with the pass that opens the live data to subscribers. In live mode a test purchase from TestFlight or App Review opens the app, through the record Apple signed, but never the account, because RevenueCat can list ones that nobody verified. The prices and the countries the website sells in are in [`shared/src/prices.ts`](../shared/src/prices.ts), and checkout refuses to start unless Stripe's price says exactly the same. In the EU and the UK a subscriber can withdraw within 14 days and gets the last payment back. The emails the law asks for there go through Resend ([`worker/src/billing/emails.ts`](src/billing/emails.ts)), and without a `RESEND_API_KEY` the website doesn't sell there for real money. The iPhone app uses the same accounts, with its session in a header instead of a cookie. It all runs in live mode, behind a closed door: until `SITE_OPEN` is `"on"` in [`wrangler.jsonc`](wrangler.jsonc), visitors get [a page saying it isn't open yet](../web/public/closed.html) from [`worker/src/front-door.ts`](src/front-door.ts), only the people in the `FREE_PEOPLE` and `SIGN_IN_PEOPLE` secrets can sign in, and checkout refuses. `FREE_PEOPLE` is a comma-separated list of email addresses that use the app for free, before and after opening. Each has to be a Gmail or Google Workspace address used with Google, or the real address shared with Apple. `SIGN_IN_PEOPLE` is written the same way, isn't required, and is for trying a subscription on iPhone before opening: they get nothing free, and the website sells them nothing. Leave it set after opening: it also keeps their sign-ins out of the count. A missing or broken list lets nobody in. To stop selling after opening, set `WEB_SALES` to `"off"` instead of closing the site: subscribers keep their access, sign-in, billing page and refunds. Never write the addresses in this repository. Without a `BILLING_MODE` setting, `/api/account`, `/api/auth/*`, `/api/billing/*` and `/api/pass` don't exist, and the live data is open to everyone. Once open, the page follows the server: when it is turned away it plays a recorded demo ([`web/public/demo/sf.json`](../web/public/demo/sf.json), made by `npm run record:demo`) and offers sign-in and a subscription ([`web/src/ui/account.ts`](../web/src/ui/account.ts)).

### Database changes

After adding a file to `worker/migrations/`, run `npx wrangler d1 migrations apply ACCOUNTS --remote -c worker/wrangler.jsonc` for the live database. The deploy doesn't do it.

## Logs

In production the Worker also sends its logs to [Axiom](https://axiom.co) when the `AXIOM_TOKEN` secret is set. Without it, logs go to the console only. Once an hour it logs `users.stats`: how many accounts there are, how many are new, on trial and paying. Only counts, and not the iPhone subscribers who never signed in, whom only RevenueCat sees. `revision` on that line is the commit that is running. Once a day, in the 16:00 UTC hour, it logs `feeds.daily`: the state of each feed, the requests made to 511, the most late, bunched and widely spaced Muni vehicles told at once that day (`muni_spacing`), the most Muni trips that were cancelled or skipped stops at once and how many of the cancelled ones its schedule doesn't have (`muni_changes`) and the days left in each bundled schedule, with `alert: "action"` when Muni's, BART's or Caltrain's has 21 or 7 days left or ended the day before. Each finished sign-in logs `auth.signin` with its `provider` (`google` or `apple`), `platform` (`web` or `app`) and `free`, whether the account never has to pay, and nothing about whose it is. `free` is left out when nobody can say. That line goes to Axiom only, never to the console (so without the secret it goes nowhere), because Cloudflare stores the request next to a console line. Cloudflare also leaves the query out of the addresses it stores (`redact_query_string`), since a sign-in comes back with a one-time code there. Sign-ins by the accounts in the `SIGN_IN_PEOPLE` secret, which are for testing, log nothing, before and after opening.
