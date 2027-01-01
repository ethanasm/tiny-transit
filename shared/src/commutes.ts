// The commutes that a rider saves, as they are kept on their own device: names and places, never a vehicle or a
// time. Nothing here is sent anywhere. It needs no map; city-commute.ts works out what a commute looks like now.

/** A place by where it is in the world, so that it outlives a map drawn another way. */
export type CommuteEnd = { name: string; detail: string; lat: number; lon: number };
export type Commute = {
  id: string;
  name: string;
  /** "here" is wherever the rider is when they look. It is never kept as coordinates. */
  from: CommuteEnd | "here";
  to: CommuteEnd;
  /** The kinds of service to leave out. */
  avoid: string[];
};
/** Why a commute can't be saved. `storage` is for a device that keeps nothing, or has no room. */
export type CommuteProblem = "name" | "place" | "same" | "full" | "storage";
export type Saved = { commutes: Commute[] } | { problem: CommuteProblem };

export const MOST_COMMUTES = 20;
export const LONGEST_NAME = 40;
const MODES = ["metro", "bart", "train", "cable", "f", "bus"];
/** Metres. Places closer than this are one: a rider this near the end of a commute is there. */
export const APART = 40;

const text = (x: unknown, longest: number): x is string => typeof x === "string" && x.trim() !== "" && x.length <= longest;

/** Around San Francisco. A place far off the map would have the planner search for streets without end. */
function end(raw: unknown): CommuteEnd | null {
  const { name, detail, lat, lon } = Object(raw) as Partial<CommuteEnd>;
  return text(name, 200) && typeof detail === "string" && detail.length <= 200 && typeof lat === "number" && typeof lon === "number" &&
    lat > 37.65 && lat < 37.9 && lon > -122.6 && lon < -122.3 ? { name, detail, lat, lon } : null;
}

const apart = (a: CommuteEnd, b: CommuteEnd) => Math.hypot((a.lat - b.lat) * 111_000, (a.lon - b.lon) * 87_800);

/** Only what a commute is made of, whatever else came with it. */
function check(raw: unknown): Commute | CommuteProblem {
  const { id, name, from, to, avoid } = Object(raw) as Partial<Record<keyof Commute, unknown>>;
  if (!text(name, Infinity) || name.trim().length > LONGEST_NAME) return "name";
  const a = from === "here" ? from : end(from), b = end(to);
  if (!text(id, 100) || !a || !b) return "place";
  if (a !== "here" && apart(a, b) < APART) return "same";
  return { id, name: name.trim(), from: a, to: b, avoid: Array.isArray(avoid) ? MODES.filter(m => avoid.includes(m)) : [] };
}

/** The commutes in what a device kept. One that can't be read is left out, and the others stay. */
export function readCommutes(kept: string | null | undefined): Commute[] {
  let raw: unknown;
  try {
    raw = JSON.parse(kept || "[]");
  } catch {
    return [];
  }
  const ids = new Set<string>();
  return (Array.isArray(raw) ? raw : []).flatMap(x => {
    const commute = check(x);
    if (typeof commute === "string" || ids.has(commute.id)) return [];
    ids.add(commute.id);
    return [commute];
  }).slice(0, MOST_COMMUTES);
}

/** Adds a commute, or puts it in place of the one with its id. */
export function putCommute(commutes: readonly Commute[], commute: Commute): Saved {
  const checked = check(commute);
  if (typeof checked === "string") return { problem: checked };
  const at = commutes.findIndex(c => c.id === checked.id);
  if (at >= 0) return { commutes: commutes.map((c, i) => i === at ? checked : c) };
  return commutes.length < MOST_COMMUTES ? { commutes: [...commutes, checked] } : { problem: "full" };
}

export const removeCommute = (commutes: readonly Commute[], id: string) => commutes.filter(c => c.id !== id);

/** The way back. Null from "here", as where the rider set out from isn't known: they have to choose a place. */
export const reverseCommute = (commute: Commute): Commute | null =>
  commute.from === "here" ? null : { ...commute, from: commute.to, to: commute.from };
