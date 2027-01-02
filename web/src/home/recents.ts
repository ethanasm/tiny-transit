// The places that trips went to and from lately, in the same list as the older map's.
import type { Place as CorridorPlace } from "@tms/shared";
import type { Place } from "@tms/shared/city-planner";
import { RECENTS_KEY } from "../ui/account-key";
import { type Endpoint, type KeyValue, inCity, loadRecents, saveRecents } from "../ui/places";

/** Market Street's own are kept as an id, which only that map can name. They stay in the list and aren't shown. */
function all(store: KeyValue | null): Endpoint[] {
  let ids: string[] = [];
  try {
    ids = (JSON.parse(store?.getItem(RECENTS_KEY) ?? "[]") as unknown[]).filter((x) => typeof x === "string");
  } catch {
    // Nothing readable was kept.
  }
  return loadRecents(store, ids.map((id) => ({ id, name: id }) as CorridorPlace));
}

/** The newest first. */
export const recentPlaces = (store: KeyValue | null, limit = 3): Place[] => all(store).flatMap((e) => e.city ?? []).slice(0, limit);

/** The rider's own place is never kept. */
export function keepRecent(store: KeyValue | null, places: readonly Place[]): void {
  saveRecents(store, all(store), places.map(inCity));
}
