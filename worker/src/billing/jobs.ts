// What has to happen without anyone opening the app: telling RevenueCat about a withdrawal again after
// that failed, and the UK's reminders. Runs only once wrangler.jsonc has a cron trigger.
import { accountsConfig } from "../accounts/config";
import { reason } from "../accounts/http";
import { Billing } from "./access";
import { type BillingEnv, billingConfig } from "./config";
import { type BillingDeps, defaults } from "./routes";

/** Cloudflare's Free plan lets one run ask others 50 times. A report takes up to 2 and a reminder about 6. */
const REPORTS = 4;
const REMINDERS = 6;

export async function runJobs(env: BillingEnv, overrides: Partial<BillingDeps> = {}): Promise<void> {
  const deps = { ...defaults, ...overrides };
  /** One person's failure doesn't stop the rest, and the next run tries it again. */
  const each = async (event: string, people: string[], work: (userId: string) => Promise<void>) => {
    for (const userId of people) {
      try {
        await work(userId);
      } catch (err) {
        deps.log(JSON.stringify({ event, error: reason(err) }));
      }
    }
  };
  try {
    const accounts = accountsConfig(env);
    if (!accounts) return;
    const billing = new Billing(accounts, billingConfig(env, accounts), deps);
    if (!billing.stripe) return;
    const now = deps.now();
    await each("withdrawal_report_failed", await billing.store.owingReports(REPORTS, now), (id) => billing.report(id));
    const owing = await billing.store.owingReminders(REMINDERS, now);
    if (owing.length && !billing.config.emailKey) return deps.log(JSON.stringify({ event: "reminders_off", error: "no email key" }));
    await each("reminder_failed", owing, (id) => billing.remind(id, now));
  } catch (err) {
    deps.log(JSON.stringify({ event: "billing_jobs_failed", error: reason(err) }));
  }
}
