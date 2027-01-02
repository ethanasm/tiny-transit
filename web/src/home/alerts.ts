// The cards that say what is wrong: trips that won't run, skipped stops, agencies' notices and elevators.
import { esc, type Icon, icon } from "./html";
import type { Network } from "../map/sf";
import type { RowId } from "./screens";
import type { Change, Lift, Notice, Service } from "./service";
import { aboutRow } from "./service";
import { ago, clockAndHalf, feedOf, routeDirection } from "./times";

export interface Fact {
  /** "warn" changes a rider's plans, "good" is an agency's word that all is well, and the rest is "neutral". */
  kind: "warn" | "good" | "neutral";
  icon?: Icon;
  title: string;
  text?: string;
  /** Who says so, and when. */
  source: string;
  url?: string;
}
const ICONS: Record<Fact["kind"], Icon> = { warn: "warn", good: "check", neutral: "info" };

/** With `press`, the attributes of a button, it opens something. Long words are cut short there, so that it has to show them. */
export function card(fact: Fact, press?: string): string {
  const tag = press ? "button" : "div";
  return `<${tag} class="h-card" data-kind="${fact.kind}" ${press ?? ""}>${icon(fact.icon ?? ICONS[fact.kind])}<span class="h-copy"><b>${esc(fact.title)}</b>${fact.text ? `<span>${esc(fact.text)}</span>` : ""}<small>${esc(fact.source)}</small></span>${press ? icon("chevron", 16, 2.5) : ""}</${tag}>`;
}
/** Only the web's own addresses: a feed's could be anything. */
export const more = (url: string | undefined, words = "More about this") =>
  /^https?:\/\//.test(url ?? "") ? `<a class="h-link" href="${esc(url!)}" target="_blank" rel="noopener">${esc(words)}</a>` : "";
/** All of it, for a dialog. */
export const whole = ({ text, source, url }: Fact, where?: string) => `${text ? `<p>${esc(text)}</p>` : ""}${where ? `<p>${esc(where)}</p>` : ""}<p>${esc(source)}</p>${more(url)}`;

const since = (agency: string, time: number | null | undefined, now: number) => (time ? `${agency} · ${ago(now - time)}` : agency);
export type Word = "bus" | "train" | "streetcar" | "cable car";
/** Every line that isn't on rails is a bus. */
export function wordFor({ routes }: Pick<Network, "routes">, line: string): Word {
  const mode = routes.find((r) => r.line === line)?.mode;
  return !mode ? "bus" : mode === "f" ? "streetcar" : mode === "cable" ? "cable car" : "train";
}

/** `titled` also says which line it is, where it doesn't stand with its line. */
export function changeFact(c: Change, word: Word, now: number, titled = false): Fact {
  const at = clockAndHalf(c.at), to = titled && c.toward && !c.skips ? ` to ${c.toward}` : "";
  const title = c.skips ? `${at} ${word} skips this stop` : `${at} ${c.agency === "BART" ? "train" : "trip"} canceled`;
  return {
    kind: "warn", title: titled ? `${c.line} · ${title}` : title, source: since(c.agency, c.time, now),
    text: !c.skips ? `This ${word}${to} won’t run${c.agency === "BART" ? "" : " at any stop"}.` : c.toward ? `It continues toward ${c.toward}.` : "It doesn’t stop here on this trip.",
  };
}

export function noticeFact(n: Notice, agency: "Muni" | "BART", time: number | null | undefined, now: number): Fact {
  return { kind: "warn", title: n.header, source: since(agency, time, now), ...(n.description && n.description !== n.header && { text: n.description }), ...(n.url && { url: n.url }) };
}

/**
 * What stands under each of a stop's rows, by its key: its next trip that is called off, and under one of them a notice
 * about its line. Under "" is what has no row, or can't be told from the other way's. The rest is on the service screen.
 */
export function rowFacts(rows: readonly RowId[], word: (line: string) => Word, changes: readonly Change[], service: Service | undefined, stop: string, now: number): Map<string, { id: string; fact: Fact }[]> {
  const out = new Map<string, { id: string; fact: Fact }[]>(), wayOf = (r: RowId) => routeDirection(r.line, r.mode, r.direction);
  for (const c of changes) {
    const fits = rows.filter((r) => r.line === c.line && (c.direction === null || c.direction === wayOf(r)));
    const row = fits.find((r) => r.sign === c.toward) ?? fits[0], key = row?.key ?? "";
    if (out.has(key)) continue;
    // A Muni trip's last stop isn't what its sign says. With several signs one way, it isn't known which was its own.
    const own = row && (row.sign === c.toward || (c.agency === "Muni" && fits.length === 1));
    out.set(key, [{ id: c.id, fact: changeFact(own ? { ...c, toward: row.sign } : c, word(c.line), now, !own) }]);
  }
  const add = (key: string, fact: { id: string; fact: Fact }) => void out.set(key, [...out.get(key) ?? [], fact]);
  for (const r of rows) {
    const feed = feedOf(r.line);
    if (!service || feed === "caltrain") continue;
    const { time, items } = service.notices[feed], notice = items.find((n) => aboutRow(n, r.line, wayOf(r), stop));
    if (!notice) continue;
    add(aboutRow(notice, r.line, wayOf(r), stop) === true ? r.key : "", { id: `n-${notice.id}`, fact: noticeFact(notice, feed === "bart" ? "BART" : "Muni", time, now) });
    break;
  }
  return out;
}

/** `station` names it where the screen doesn't. */
export function liftFact(lift: Lift, time: number | null | undefined, now: number, station?: string): Fact {
  const at = station ? `${station}: ` : "", title = (words: string) => at + (at ? words[0]!.toLowerCase() + words.slice(1) : words);
  if (lift.is === "out") return { kind: "warn", icon: "lift", title: title("Elevator out of service"), text: `${lift.where ? `BART lists “${lift.where}”. ` : ""}Step-free access here may be affected.`, source: since("BART", time, now) };
  if (lift.is === "clear") return { kind: "good", title: title("No elevator outages reported"), text: "Check BART for changes before traveling.", source: since("BART", time, now) };
  if (lift.last) return { kind: "neutral", title: title("Elevator status unknown"), text: "An elevator here was last reported out. We can’t confirm whether it’s back in service.", source: `BART · Last report ${clockAndHalf(lift.last)}` };
  return { kind: "neutral", title: title("Elevator status unknown"), text: lift.silent ? "BART’s elevator feed is unavailable. Check before you travel." : "BART’s report couldn’t be read in full. Check before you travel.", source: "BART · No recent report" };
}
