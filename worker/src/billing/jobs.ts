// What has to happen without anyone opening the app: logging how many accounts there are, telling RevenueCat about a web subscription again after
// that failed, the UK's reminders, and a daily look at every subscription in case news of it was missed. Runs only once wrangler.jsonc has a cron trigger.
import { accountsConfig } from "../accounts/config";
import { reason } from "../accounts/http";
import { Billing, RENEWAL_SECONDS } from "./access";
import { type BillingEnv, billingConfig } from "./config";
import { type BillingDeps, defaults } from "./routes";

/** Cloudflare's Free plan lets one run ask others 50 times. Each line in the log is one, two are left for the last, one for the day's line (upkeep.ts) or the screens' (board.ts), which never come in the same run, and one for the ride links' (share.ts). */
const REQUESTS = 46;
/** A report takes up to 4 requests, a reminder 4 and a check 2, or 5 after a refund. Each can add two lines. */
const REPORTS = 2;
const REMINDERS = 6;
const CHECKS = 20;
const CHECK_REQUESTS = 7;

export async function runJobs(env: BillingEnv, overrides: Partial<BillingDeps> = {}): Promise<void> {
  const deps = { ...defaults, ...overrides };
  let asked = 0;
  const { fetch } = deps;
  deps.fetch = (url, init) => {
    asked++;
    return fetch(url, init);
  };
  const { log } = deps;
  deps.log = (line) => {
    asked++;
    log(line);
  };
  /** One person's failure doesn't stop the rest, and the next run tries it again. */
  const each = async <T>(event: string, people: T[], work: (one: T) => Promise<void>) => {
    for (const one of people) {
      try {
        await work(one);
      } catch (err) {
        deps.log(JSON.stringify({ event, error: reason(err) }));
      }
    }
  };
  try {
    const accounts = accountsConfig(env);
    if (!accounts) return;
    const billing = new Billing(accounts, billingConfig(env, accounts), deps);
    const now = deps.now();
    // Only counts, for the money dashboard. Never an account, an address or a place.
    try {
      deps.log(JSON.stringify({ event: "users.stats", ...(env.REVISION && { revision: env.REVISION }), ...(await billing.store.totals(now, RENEWAL_SECONDS)) }));
    } catch (err) {
      deps.log(JSON.stringify({ event: "user_stats_failed", error: reason(err) }));
    }
    if (!billing.stripe) return;
    await each("withdrawal_report_failed", await billing.store.owingReports(REPORTS, now), (due) => billing.report(due.user_id, now, due.id));
    const owing = await billing.store.owingReminders(REMINDERS, now);
    if (owing.length && !billing.config.emailKey) deps.log(JSON.stringify({ event: "reminders_off", error: "no email key" }));
    else await each("reminder_failed", owing, (id) => billing.remind(id, now));
    // Whoever is left over comes first in the next run.
    await each("subscription_check_failed", await billing.store.owingChecks(CHECKS, now), async (id) => {
      if (asked + CHECK_REQUESTS > REQUESTS) return;
      if (await billing.store.takeTurn(id, "refresh_at", 1, now)) await billing.refresh(id, now);
    });
  } catch (err) {
    deps.log(JSON.stringify({ event: "billing_jobs_failed", error: reason(err) }));
  }
}
