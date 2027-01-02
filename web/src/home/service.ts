// What the agencies say about service. The answer is PublicService in worker/src/public-data.ts.
import { feedOf } from "./times";

export interface Notice {
  id: string;
  header: string;
  description?: string;
  url?: string;
  about: { line?: string }[];
}
interface Notices { known: boolean; items: Notice[] }
export interface Service {
  generatedAt: number;
  notices: { muni: Notices; bart: Notices };
  elevators: { known: boolean; text: string; stations: string[] };
}
export interface Summary {
  notices: Notice[];
  /** BART's words about the elevators that are out. */
  elevators?: string;
  /** Without it, no notices doesn't mean that all is well. */
  known: boolean;
}

/** Without a line it is about a kind of service or a place, so it may be about these too. */
const concerns = ({ about }: Notice, lines: ReadonlySet<string>) =>
  !about.length || about.some(({ line }) => line === undefined || lines.has(line));

/** What is known for these lines. It is only clear when every agency that they belong to has said so. */
export function summary(service: Service | undefined, lines: ReadonlySet<string>): Summary {
  const feeds = new Set([...lines].map(feedOf));
  if (!service || !feeds.size) return { notices: [], known: false };
  const { notices: { muni, bart }, elevators } = service;
  // Nothing tells us of Caltrain's.
  let known = !feeds.has("caltrain");
  const notices: Notice[] = [];
  if (feeds.has("muni")) {
    notices.push(...muni.items.filter((n) => concerns(n, lines)));
    known &&= muni.known;
  }
  if (!feeds.has("bart")) return { notices, known };
  return { notices: [...notices, ...bart.items], known: known && bart.known && elevators.known,
    ...(elevators.stations.length ? { elevators: elevators.text } : {}) };
}

export const countOf = (s: Summary) => s.notices.length + (s.elevators ? 1 : 0);
export function summaryText(s: Summary): string {
  const count = countOf(s);
  if (count) return `${count} active notice${count === 1 ? "" : "s"}`;
  return s.known ? "No active notices" : "Notices unavailable";
}
