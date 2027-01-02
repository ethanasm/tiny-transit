// "Service spacing": Muni vehicles that are late, close together or far apart, by Muni's own predictions. An event that
// is no longer listed may only have gone without news, so nothing here ever says that one is over.
import { type Fact, type Word, card, wordFor } from "./alerts";
import type { Ask, Page, Screen, View } from "./screens";
import { ago, clockAndHalf } from "./times";

interface Who { tripId: string; vehicleId: string }
interface Event { line: string; direction: 0 | 1; stopId: string; stop?: string; time: number; expires: number; at: number; seconds: number }
export interface Pair extends Event { first: Who; second: Who; usual: number }
/** The answer of /api/muni-spacing: MuniSpacing in worker/src/muni-spacing.ts. */
export interface Spacing {
  time: number | null;
  expires: number | null;
  known: boolean;
  /** Lines whose spacing could be judged. */
  judged?: string[];
  late: (Event & Who)[];
  bunches: Pair[];
  gaps: Pair[];
}
const EVERY = 30_000;
const min = (seconds: number) => Math.max(1, Math.round(seconds / 60));
const many = (word: Word) => word === "bus" ? "buses" : `${word}s`;

/** What to say of a line now, or undefined when nothing is known of it. Each only for as long as its predictions hold. */
export function spacingFacts(answer: Spacing | undefined, line: string, word: Word, now: number, toward: (vehicleId: string) => string | undefined): { id: string; fact: Fact }[] | undefined {
  if (!answer) return;
  const good = <T extends Event>(list: readonly T[]) => list.filter((e) => e.line === line && e.expires > now && e.at > now).sort((a, b) => a.at - b.at);
  const at = ({ stop }: Event) => stop ? ` at ${stop}` : "", to = (w: Who) => {
    const sign = toward(w.vehicleId);
    return sign ? ` to ${sign}` : "";
  };
  const gaps = good(answer.gaps), taken = new Set<Pair>();
  const facts = [
    ...good(answer.late).map((e) => ({ id: `late-${e.tripId}`, fact: {
      kind: "warn", title: `${line} · ${min(e.seconds)} min late`, source: `Muni · ${ago(now - e.time)}`,
      text: `The ${word}${to(e)} is expected${at(e)} at ${clockAndHalf(e.at)} instead of ${clockAndHalf(e.at - e.seconds)}.`,
    } satisfies Fact })),
    ...good(answer.bunches).map((e) => {
      const gap = gaps.find((g) => g.direction === e.direction && g.first.tripId === e.second.tripId);
      if (gap) taken.add(gap);
      const due = [min(e.at - now), Math.max(min(e.at - now), min(e.at + e.seconds - now))], time = Math.min(e.time, gap?.time ?? e.time);
      return { id: `close-${e.first.tripId}-${e.second.tripId}`, fact: {
        kind: "neutral", title: `${line} · Close together`, text: `Two ${many(word)}${to(e.first)} are due${at(e)} in ${due[0] === due[1] ? `${due[0]} min` : `${due[0]} and ${due[1]} min`}.`,
        source: `${e.seconds < 60 ? "Less than 1" : min(e.seconds)} min apart${gap ? ` · Then a ${min(gap.seconds)} min gap` : ""} · ${ago(now - time)}`,
      } satisfies Fact };
    }),
  ];
  return [...facts, ...gaps.filter((g) => !taken.has(g)).map((e) => ({ id: `gap-${e.first.tripId}-${e.second.tripId}`, fact: {
    kind: "neutral", title: `${line} · ${min(e.seconds)} min gap`, source: `Usually about ${min(e.usual)} min · ${ago(now - e.time)}`,
    text: `After the ${word}${to(e.first)} due${at(e)} at ${clockAndHalf(e.at)}, the next is expected at ${clockAndHalf(e.at + e.seconds)}.`,
  } satisfies Fact }))];
}

export function spacingScreen(page: Page): Screen<View<"spacing">> {
  let answer: Spacing | undefined, failed = false;
  const spacing: Ask<View<"spacing">, Spacing> = {
    every: EVERY,
    ask: () => page.live<Spacing>("/api/muni-spacing"),
    answered(now) {
      failed = !now?.late;
      if (now?.late) answer = now;
      page.update();
    },
  };
  return {
    asks: [spacing],
    refresh: ({ stop }) => void page.list(stop),
    html({ line }) {
      const now = page.now(), word = wordFor(page.network, line);
      const known = !!answer?.known && !!answer.judged?.includes(line) && answer.expires !== null && answer.expires > now;
      // One whose time is up may still be so, and only a newer answer can say more.
      const lapsed = !!answer && [...answer.late, ...answer.bunches, ...answer.gaps].some((e) => e.line === line && (e.expires <= now || e.at <= now));
      const facts = spacingFacts(answer, line, word, now, (id) => page.fixes.find((f) => f.id === id)?.destination) ?? [];
      const body = page.checking || (!answer && !failed) ? '<p class="h-none">Checking Muni’s predictions…</p>' : [
        ...facts.map((f) => `<div id="h-f-${f.id.replace(/[^\w-]/g, "")}">${card(f.fact)}</div>`),
        ...(facts.length ? [] : !known || lapsed ? [card({ kind: "neutral", title: `${line} · Spacing unavailable`, text: "There isn’t enough recent news from Muni. Check again later.", source: answer?.time ? `Muni · Last update ${clockAndHalf(answer.time)}` : "Muni · No recent report" })]
          : [card({ kind: "neutral", title: `${line} · Nothing unusual found`, text: `We found no ${many(word)} running late or close together. Muni doesn’t report every missing ${word}.`, source: `Muni · ${ago(now - answer!.time!)}` })]),
      ].join("");
      const since = answer?.time && (known || facts.length) ? ` · ${ago(now - answer.time)}` : "";
      return `${page.head("Service spacing", `<span class="h-fresh">Muni · Predicted intervals${since}</span>`)}<div class="h-facts">${body}</div>`;
    },
    scene: ({ stop, line }) => page.sceneAt(stop, line),
    kept: ({ is, stop: { name, x, y }, line }) => ({ is, stop: { name, x, y }, line }),
    pressPin: () => page.back(),
  };
}
