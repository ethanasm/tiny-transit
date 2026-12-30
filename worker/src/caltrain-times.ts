// When a Caltrain waiting at 4th & King is due to leave. Caltrain's live feed has no predictions.
import timetable from "./caltrain-departures.json";

const trains: Record<string, number[]> = timetable.trains;
/** Seconds a train may stand past its time before the timetable no longer says when it leaves. */
const LATE = 60;
/** Seconds ahead that a waiting train's time is worth sending. */
const AHEAD = 3 * 3600;
const DAY = 86400;

const local = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

/** Unix seconds at which a train is due at 4th & King and 22nd Street, if it still is at `time`. */
export function caltrainStops(train: string, time: number): Record<string, number> | undefined {
  const at = Object.hasOwn(trains, train) ? trains[train] : undefined;
  if (!at) return;
  const [leaves, next] = at as [number, number];
  const part = Object.fromEntries(local.formatToParts(time * 1000).map((p) => [p.type, p.value]));
  if (`${part.year}${part.month}${part.day}` > timetable.until) return;
  const clock = Number(part.hour) * 3600 + Number(part.minute) * 60 + Number(part.second);
  // The timetable runs past midnight, so look for the time nearest to now on either day.
  let wait = leaves * 60 - clock;
  if (wait > DAY / 2) wait -= DAY;
  else if (wait < -DAY / 2) wait += DAY;
  if (wait < -LATE || wait > AHEAD) return;
  return { "4th & King": time + wait, "22nd Street": time + wait + (next - leaves) * 60 };
}
