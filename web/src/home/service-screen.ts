// "Service & accessibility": everything that the agencies say about the lines at a stop, or near the rider.
import { type Fact, card, changeFact, liftFact, noticeFact, whole, wordFor } from "./alerts";
import { esc, icon } from "./html";
import type { Named, Page, Screen, View } from "./screens";
import { type Change, type Summary, changesAt, stopsOf, stationOf, summary, toldAll } from "./service";
import { type Row, feedOf, routeDirection } from "./times";

const AGENCIES = { muni: "Muni", bart: "BART", caltrain: "Caltrain" } as const;
const byId = <T extends { id: string }>(all: T[]) => [...new Map([...all].reverse().map((x) => [x.id, x])).values()];

/** What is known at these stops for these lines. */
export function summaryAt(page: Pick<Page, "service" | "network" | "buses" | "now">, stops: readonly Named[], lines: ReadonlySet<string>): Summary {
  const { service, network, buses } = page, now = page.now();
  // The nearest stop's comes first, and stays.
  const changes = byId(stops.flatMap((s): Change[] => changesAt(service, s, network, buses, now))).filter((c) => lines.has(c.line)).sort((a, b) => a.at - b.at);
  const stations = [...lines].some((l) => feedOf(l) === "bart") ? [...new Set(stops.flatMap((s) => stationOf(network, s) ?? []))] : [];
  return summary(service, lines, stations, changes);
}

export function serviceScreen(page: Page): Screen<View<"service">> {
  let rows: readonly Row[] = [];
  /** One that only skips the stop goes on to what its sign says, if its line has one sign that way. */
  const signed = (c: Change): Change => {
    const [row, other] = c.skips ? rows.filter((r) => r.line === c.line && routeDirection(r.line, r.mode, r.direction) === c.direction) : [];
    return row && !other ? { ...c, toward: row.sign } : c;
  };
  return {
    refresh: ({ stop }) => { rows = stop ? page.list(stop) : []; },
    html({ stop, nearby, lines }) {
      const { service, network } = page, now = page.now(), feeds = [...new Set(lines.map(feedOf))];
      const s = summaryAt(page, stop ? [stop] : nearby, new Set(lines)), where = stop?.name;
      const pressed = (id: string, fact: Fact, at = where, title = fact.title) => card(fact, page.act(`h-f-${id}`, () => void page.pop(title, whole(fact, at))));
      const out = s.changes.map((c) => {
        const fact = changeFact(signed(c), wordFor(network, c.line), now, true);
        return pressed(c.id, where ? fact : { ...fact, source: `${fact.source} · ${c.stop}` });
      });
      for (const feed of ["muni", "bart"] as const) {
        if ((feeds.length && !feeds.includes(feed)) || !service) continue;
        const { time, items } = service.notices[feed], agency = AGENCIES[feed], known = toldAll(service, feed, new Set(lines));
        for (const n of items.filter((n) => s.notices.includes(n))) {
          // Only its own stops' names, or this one would read as the one that is closed.
          const fact = noticeFact(n, agency, time, now), at = stopsOf(n);
          out.push(pressed(`n-${n.id}`, at ? { ...fact, source: `${fact.source} · ${at}` } : fact, ""));
        }
        if (!known && feeds.length) out.push(card({ kind: "neutral", title: `${agency} notices unavailable`, text: `There may be changes that ${agency} hasn’t been able to tell us.`, source: "Check before you travel" }));
      }
      if (!service) out.push(card({ kind: "neutral", title: "Notices unavailable", text: "The agencies’ notices haven’t loaded. Check before you travel.", source: feeds.map((f) => AGENCIES[f]).join(", ") }));
      else if (!feeds.length) out.push(card({ kind: "neutral", title: "No lines to check", text: "Open a stop to see the notices for its lines.", source: "Muni, BART" }));
      else if (!out.length && feeds.some((f) => f !== "caltrain")) out.push(card({ kind: "neutral", title: "No active notices", text: "Agencies don’t report every canceled trip.", source: feeds.filter((f) => f !== "caltrain").map((f) => AGENCIES[f]).join(" · ") }));
      if (feeds.includes("caltrain")) out.push(card({ kind: "neutral", title: "Caltrain isn’t included", text: "We don’t have Caltrain’s notices. Check caltrain.com.", source: "Caltrain" }));
      const named = (code: string) => network.stops.find((n) => n.bart === code)?.name;
      for (const [code, lift] of s.lifts) out.push(pressed(`lift-${code}`, liftFact(lift, service!.elevators.time, now, stop ? undefined : named(code))));
      if (s.lifts.size) {
        if ([...s.lifts.values()].some((l) => l.is !== "clear")) out.push('<p class="h-none">No step-free alternative has been verified.</p>');
        out.push(`<a class="h-primary" href="https://www.bart.gov/stations/elevators" target="_blank" rel="noopener">Check BART elevator status ${icon("east", 19)}</a>`);
      }
      const agencies = feeds.map((f) => AGENCIES[f]).join(" and ");
      return `${page.head(where ?? "Service & accessibility", `<span class="h-fresh">${esc(where ? `${agencies} · Service & accessibility` : agencies)}</span>`)}<div class="h-facts">${out.join("")}</div>`;
    },
    scene: ({ stop }) => stop ? page.sceneAt(stop) : page.home(),
    kept: ({ is, stop, nearby, lines }) => ({ is, ...(stop && { stop: plain(stop) }), nearby: nearby.map(plain), lines }),
    pressPin: () => page.back(),
  };
}
const plain = ({ name, x, y }: Named): Named => ({ name, x, y });
