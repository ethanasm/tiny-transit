// A BART train's platform, cars and delay. The times come from one of BART's feeds and the cars from another, so a
// train that can't be told from another has no cars and no delay here, only its platform.
import { card } from "./alerts";
import { esc, icon } from "./html";
import type { Ask, Named, Page, View } from "./screens";
import { stationOf } from "./service";
import { type Row, ago, clockAndHalf, routeDirection } from "./times";

/** The answer of /api/bart-trains: BartTrains in worker/src/bart-details.ts. */
export interface Trains {
  time: number | null;
  known: boolean;
  trains: Record<string, { cars?: number; delay?: number }>;
  platforms?: Record<string, Record<string, string>>;
}
const EVERY = 30_000;
/** Seconds after which an answer says nothing about now. */
const LASTS = 120;

/** What is known of one train at a station. */
export interface Train { platform?: string; cars?: number; delay?: number }
export function trainOf(answer: Trains | undefined, vehicle: string | undefined, station: string | undefined): Train {
  const trip = vehicle?.startsWith("bart:") ? vehicle.slice("bart:".length) : undefined;
  if (!answer || !trip) return {};
  const at = station && answer.platforms?.[trip]?.[station];
  return { ...(answer.known ? answer.trains[trip] : {}), ...(at && { platform: at }) };
}
/** Within a minute it is on time. */
export const lateness = (delay: number | undefined) => delay === undefined ? "Unknown" : delay < 60 ? "On time" : `${Math.round(delay / 60)} min late`;

/** The stations in the city to the East Bay, in order. Every train calls at all of them. */
const EASTWARD = ["BALB", "GLEN", "24TH", "16TH", "CIVC", "POWL", "MONT", "EMBR"];
/** Where a train goes on to, as far as the map has it, and the first past it. */
export function ahead(station: string, direction: number, sign: string, name: (code: string) => string | undefined): string[] {
  const order = direction === 0 ? EASTWARD : [...EASTWARD].reverse(), i = order.indexOf(station);
  if (i < 0) return [];
  const names = order.slice(i + 1).flatMap((c) => name(c) ?? []), end = names.indexOf(sign);
  return end >= 0 ? names.slice(0, end + 1) : [...names, direction === 0 ? "West Oakland" : "Daly City"];
}

export class TrainDetails {
  private answer: Trains | undefined;
  /** When it came, by the server's clock, and whether the last request got none. */
  private got = -Infinity;
  private failed = false;

  /** `color` is a line's. */
  constructor(private readonly page: Page, private readonly color: (row: Row) => string) {}

  /** For a stop that BART calls at, or one BART row of it. */
  readonly ask: Ask<View<"both"> | View<"detail">, Trains> = {
    every: EVERY,
    when: (view) => !this.page.guest && !!this.station(view.stop) && (view.is === "both" || view.row.mode === "bart"),
    ask: () => this.page.live<Trains>("/api/bart-trains"),
    answered: (answer) => {
      this.failed = !answer?.trains;
      if (answer?.trains) [this.answer, this.got] = [answer, this.page.now()];
      this.page.update();
    },
  };

  private station = (stop: Named) => stationOf(this.page.network, stop);
  private get recent() { return !this.page.checking && this.page.now() - this.got < LASTS; }
  private of = (row: Row, stop: Named) => trainOf(this.recent ? this.answer : undefined, row.times[0]?.id, this.station(stop));

  platform = (row: Row, stop: Named) => row.mode === "bart" ? this.of(row, stop).platform : undefined;

  /** "East Bay · Yellow Line" */
  under(row: Row): string {
    const way = routeDirection(row.line, row.mode, row.direction) === 0 ? "East Bay" : row.sign === "Daly City" ? "" : "Toward Daly City";
    return esc([way, `${row.line} Line`].filter(Boolean).join(" · "));
  }

  html(row: Row, stop: Named): string {
    const { page } = this, [first] = row.times, now = page.now();
    if (!first && !page.checking && page.fresh.has(row.line)) return "";
    if (!page.checking && (!page.fresh.has(row.line) || (this.failed && !this.recent))) {
      const last = page.fresh.has(row.line) ? this.answer?.time : undefined;
      return card({ kind: "neutral", title: "Live train details unavailable", text: "Check the station display for your train and platform.", source: last ? `BART · Last update ${clockAndHalf(last)}` : "BART · No recent report" });
    }
    const waiting = !this.recent, { platform, cars, delay } = this.of(row, stop);
    const word = (known: string | undefined) => waiting ? "…" : known ?? "Unknown";
    const stats = `<button class="h-stats" style="--line: ${esc(this.color(row))}" ${page.act("h-stats", () => this.explain(row, stop))}><span><small>Platform</small><b>${esc(word(platform))}</b></span><span><small>Cars</small><b>${esc(word(cars?.toString()))}</b></span>
      <span><small>Delay</small><b${delay !== undefined && delay >= 60 ? ' class="late"' : ""}>${word(delay === undefined ? undefined : lateness(delay))}</b></span>${cars ? `<span class="h-cars" role="img" aria-label="${cars} cars">${"<i></i>".repeat(cars)}</span>` : ""}</button>`;
    const reason = waiting || cars ? "" : delay !== undefined ? "BART hasn’t reported this train’s length."
      : now - (this.answer?.time ?? 0) < LASTS * 2 && this.answer?.known ? "BART’s list doesn’t clearly match this train. Check the station display for train length and delay."
      : "BART’s train list is unavailable. Check the station display for train length and delay.";
    return `${stats}${reason && `<p class="h-reason">${reason}</p>`}`;
  }

  /** The row that says where the train goes next, and opens the rest. */
  next(row: Row, stop: Named): string {
    const code = this.station(stop), { network } = this.page, name = (c: string) => network.stops.find((s) => s.bart === c)?.name;
    const stations = code ? ahead(code, routeDirection(row.line, row.mode, row.direction), row.sign, name) : [];
    if (!stations.length) return "";
    return `<button class="h-more" ${this.page.act("h-stations", () => {
      const beyond = stations.at(-1) === row.sign ? "" : `<li>Continues to ${esc(row.sign)}</li>`;
      this.page.pop(`Toward ${row.sign}`, `<ol class="h-calls"><li>${esc(stop.name)}</li>${stations.map((s, i) => `<li>${i ? "" : "Next · "}${esc(s)}</li>`).join("")}${beyond}</ol>`);
    })}>${icon("train")}<span>Next stop · ${esc(stations[0]!)}</span>${icon("chevron", 16, 2.5)}</button>`;
  }

  private explain(row: Row, stop: Named) {
    const { platform, delay, cars } = this.of(row, stop), [first] = row.times, { answer, page } = this, made = answer?.time;
    const lines = [
      !this.recent ? "BART’s train list hasn’t loaded yet." : platform ? `Platform ${platform}, from BART’s live times.` : "BART hasn’t said which platform.",
      !this.recent ? "" : cars ? `${cars} cars.` : "The train’s length isn’t known.",
      !first ? "" : delay === undefined ? `Expected about ${clockAndHalf(first.at)}. Its delay isn’t known.`
        : delay < 60 ? `Expected about ${clockAndHalf(first.at)}, on time.` : `Scheduled about ${clockAndHalf(first.at - delay)}. Expected about ${clockAndHalf(first.at)}, ${lateness(delay)}.`,
      made ? `BART · Updated ${ago(page.now() - made)}` : "",
    ];
    page.pop("BART train information", lines.filter(Boolean).map((l) => `<p>${esc(l)}</p>`).join(""));
  }
}
