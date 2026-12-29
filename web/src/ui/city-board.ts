// All SF's station board as departure rows, in the same shape as Market Street's.
import type { Arrival } from "@tms/shared/city-planner";
import { type RowView, TIMES, shortSign } from "./departures";

export interface CityRow extends RowView {
  line: string;
  mode: string;
  service?: string;
  /** Minutes to each of its next vehicles, soonest first. */
  minutes: number[];
  /** The soonest one, to show on the map. */
  vehicleId: string;
}

export interface CityRowSource {
  /** Names of directions 0 and 1. */
  directions: readonly string[];
  /** Local, Limited or Express, for a Caltrain that reports it. */
  service: (a: Arrival) => string | undefined;
  /** What a service is called, e.g. "Muni Metro". */
  mode: (mode: string) => string;
  badge: (a: Arrival, service?: string) => { text: string; bg: string; fg: string };
}

const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
// The N's inbound runs are signed for the Caltrain station and the ballpark, at its 4th & King terminus.
const signPlaces: Record<string, string> = { caltrainballpark: "4thking" };

/** A run signed for this stop ends here, so it is not leaving. */
export function endsAt(destination: string, stop: string): boolean {
  const sign = fold(shortSign(destination));
  return (signPlaces[sign] ?? sign) === fold(stop);
}

/**
 * One row per line, destination, direction and Caltrain service, with up to three times. Every time
 * is worked out from where the vehicle is, never a prediction from the agency, so none is "live".
 */
export function cityRows(arrivals: readonly Arrival[], source: CityRowSource): CityRow[] {
  const groups = new Map<string, { a: Arrival; service?: string; title: string; minutes: number[] }>();
  for (const a of [...arrivals].sort((x, y) => x.minutes - y.minutes)) {
    const service = source.service(a);
    const title = shortSign(a.destination);
    const key = [a.mode, a.line, title, a.direction, service ?? ""].join(":");
    const group = groups.get(key);
    if (!group) groups.set(key, { a, service, title, minutes: [a.minutes] });
    else if (group.minutes.length < TIMES) group.minutes.push(a.minutes);
  }
  return [...groups].map(([key, { a, service, title, minutes }]) => {
    const { text, bg, fg } = source.badge(a, service);
    const [m, ...rest] = minutes;
    return {
      key,
      agency: a.mode === "bart" ? "bart" : a.mode === "train" ? "caltrain" : "muni",
      line: a.line,
      mode: a.mode,
      service,
      badge: text,
      color: bg,
      textColor: fg,
      title,
      sub: `${source.mode(a.mode)}${service ? ` ${service}` : ""} · ${source.directions[a.direction]}`,
      first: m ? `~${m} min` : "now",
      next: rest.length ? `then ${rest.join(", ")}` : "estimated",
      live: false,
      tone: "estimated",
      minutes,
      vehicleId: a.id,
    };
  });
}

/** The row as one sentence, for screen readers. */
export function cityRowLabel(r: CityRow): string {
  const m = r.minutes[0]!;
  const when = m === 0 ? "leaving now" : `in ${m} ${m === 1 ? "minute" : "minutes"}`;
  const line = r.mode === "train" ? "" : r.mode === "bart" ? `${r.line} Line, ` : `Muni ${r.line}, `;
  return `${line}${r.title}, ${r.sub}: ${when}, estimated${r.next.startsWith("then") ? `, ${r.next} minutes` : ""}.`;
}
