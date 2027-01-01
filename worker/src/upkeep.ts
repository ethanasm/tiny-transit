// What the health check and one log line a day say beside the live feeds: which version is running, and how
// long the schedules built into the app still hold.
import published from "../../tools/gtfs/feeds.json";
import type { Log } from "./axiom";
import type { Health } from "./poller";

const AGENCIES = { SF: "muni", BA: "bart", CT: "caltrain", GG: "goldengate", SM: "samtrans" } as const;
type Schedules = Record<(typeof AGENCIES)[keyof typeof AGENCIES], number>;
/** Days left at which someone has to act, and the first day past the end. */
const ACT = new Set([21, 7, -1]);
/** Their times are built in. Of the other two it is only stops and paths, which outlast a schedule. */
const TIMES = ["muni", "bart", "caltrain"] as const;
/** The hourly job that also writes the day's line, in UTC: morning in San Francisco. */
const HOUR_OF_DAY = 16;
export const isDailyRun = (now: number) => new Date(now * 1000).getUTCHours() === HOUR_OF_DAY;

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
const days = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** Days until each agency's schedule ends: 0 on its last day, below 0 after it. */
export function scheduleDays(now: number): Schedules {
  const from = days(today.format(now * 1000));
  return Object.fromEntries(Object.entries(AGENCIES).map(([code, name]) => {
    const { through } = published[code as keyof typeof AGENCIES];
    return [name, days(through.replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3")) - from];
  })) as Schedules;
}

/** One line a day, for whoever looks after the app. */
export async function dailyLine(now: number, health: () => Promise<Health>, log: Log, revision?: string): Promise<void> {
  if (!isDailyRun(now)) return;
  const schedules = scheduleDays(now);
  const act = TIMES.some((agency) => ACT.has(schedules[agency]));
  try {
    const { status, idle, calls511, feeds, others, spacing, changes, weather } = await health();
    const lastGood = Object.fromEntries(Object.entries({ ...feeds, ...others }).map(([name, feed]) => [name, feed.lastGood]));
    log(JSON.stringify({ event: "feeds.daily", state: status, idle, calls511, last_good: { ...lastGood, ...(weather && { weather: weather.lastGood }) }, ...(spacing.time !== null && now - spacing.time < 86_400 && { muni_spacing: spacing.most }), ...(changes.time !== null && now - changes.time < 86_400 && { muni_changes: changes.most }), schedule_days: schedules, ...(revision && { revision }), ...(act && { alert: "action" }) }));
  } catch (err) {
    log(JSON.stringify({ event: "feeds_daily_failed", schedule_days: schedules, error: err instanceof Error ? err.name : "unknown" }));
  }
}
