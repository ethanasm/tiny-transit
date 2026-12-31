# The server

A Cloudflare Worker that asks 511 and BART where everything is, and answers the web page and the iPhone app.

The Worker and one Durable Object share upstream requests across visitors. The apps can poll more often than the transit agencies refresh their data. Both maps share one regional 511 vehicle request every three minutes while active. It preserves the operator prefix on regional bus routes and uses the next reserved request to check Caltrain directly if regional train reports are stale or missing.

## Endpoints

| Endpoint | Contents |
| --- | --- |
| `/api/static` | Market Street stops, route shapes and line styles |
| `/api/snapshot` | Corridor vehicles, trips and arrival predictions |
| `/api/health` | For uptime checks. Says whether each live feed is `ok`, `failing` (every fetch for 15 minutes failed) or `idle` (nobody has asked in 30 minutes). Answers 503 when the app fails or no feed works. One agency out, which includes a refused 511 token, is `"status":"degraded"` with a 200. It never calls 511 or BART. |
| `/api/sf-vehicles?buses=1` | Citywide rail and bus reports with headings and destinations. Omit the query for rail only. `upcoming` has BART trains with times to list but no place on the map yet. `stale` says when Muni or BART data is behind. |
| `/api/sf-vehicles?buses=regional` | Golden Gate Transit and SamTrans positions with GPS coordinates and compass bearings for Market Street |

## Accounts and subscriptions

Google and Apple sign-in is in [`worker/src/accounts/`](src/accounts/), with its D1 tables in [`worker/migrations/`](migrations/). Subscriptions, sold by Stripe on the web and Apple on iPhone and recorded by RevenueCat, are in [`worker/src/billing/`](src/billing/), along with the pass that opens the live data to subscribers. The prices and the countries the website sells in are in [`shared/src/prices.ts`](../shared/src/prices.ts), and checkout refuses to start unless Stripe's price says exactly the same. In the EU and the UK a subscriber can withdraw within 14 days and gets the last payment back. The emails the law asks for there go through Resend ([`worker/src/billing/emails.ts`](src/billing/emails.ts)), and without a `RESEND_API_KEY` the website doesn't sell there for real money. The iPhone app uses the same accounts, with its session in a header instead of a cookie. It all runs in live mode, behind a closed door: until `SITE_OPEN` is `"on"` in [`wrangler.jsonc`](wrangler.jsonc), visitors get [a page saying it isn't open yet](../web/public/closed.html) from [`worker/src/front-door.ts`](src/front-door.ts), only the people in the `FREE_PEOPLE` and `SIGN_IN_PEOPLE` secrets can sign in, and checkout refuses. `FREE_PEOPLE` is a comma-separated list of email addresses that use the app for free, before and after opening. Each has to be a Gmail or Google Workspace address used with Google, or the real address shared with Apple. `SIGN_IN_PEOPLE` is written the same way, isn't required, and is for trying a subscription on iPhone before opening: they get nothing free, and the website sells them nothing. A missing or broken list lets nobody in. To stop selling after opening, set `WEB_SALES` to `"off"` instead of closing the site: subscribers keep their access, sign-in, billing page and refunds. Never write the addresses in this repository. Without a `BILLING_MODE` setting, `/api/account`, `/api/auth/*`, `/api/billing/*` and `/api/pass` don't exist, and the live data is open to everyone. Once open, the page follows the server: when it is turned away it plays a recorded demo ([`web/public/demo/sf.json`](../web/public/demo/sf.json), made by `npm run record:demo`) and offers sign-in and a subscription ([`web/src/ui/account.ts`](../web/src/ui/account.ts)).

## Test copy

Sign-in and payment are tried on a private second Worker, [`worker/wrangler.test.jsonc`](wrangler.test.jsonc), with the providers' test modes and its own database. It plays recorded trains, so it never calls 511, and only people named in its `TEST_PEOPLE` secret can sign in. The list is read at sign-in, so taking someone off it also means deleting their account there. The deploy workflow updates it after the live site. After adding a file to `worker/migrations/`, run `npx wrangler d1 migrations apply ACCOUNTS --remote -c worker/wrangler.test.jsonc`, and the same with `-c worker/wrangler.jsonc` for the live database. The deploy doesn't do either.

## Logs

In production the Worker also sends its logs to [Axiom](https://axiom.co) when the `AXIOM_TOKEN` secret is set. Without it, logs go to the console only. Once an hour it logs `users.stats`: how many accounts there are, how many are new, on trial and paying. Only counts, and not the iPhone subscribers who never signed in, whom only RevenueCat sees. Each finished sign-in logs `auth.signin` with its `provider` (`google` or `apple`), `platform` (`web` or `app`) and `free`, whether the account never has to pay, and nothing about whose it is. `free` is left out when nobody can say. That line goes to Axiom only, never to the console (so without the secret it goes nowhere), because Cloudflare stores the request next to a console line. Cloudflare also leaves the query out of the addresses it stores (`redact_query_string`), since a sign-in comes back with a one-time code there.
