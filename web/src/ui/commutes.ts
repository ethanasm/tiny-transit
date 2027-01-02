// The rider's saved commutes in this browser. Nothing is sent to the server. Only the unfinished home shows them.
import { type Commute, putCommute, readCommutes, removeCommute, type Saved } from "../../../shared/src/commutes";
import { COMMUTES_KEY, isAway } from "./account-key";
import type { KeyValue } from "./places";

export function loadCommutes(store: KeyValue | null): Commute[] {
  try {
    return readCommutes(store?.getItem(COMMUTES_KEY));
  } catch {
    return [];
  }
}

/** Unlike a recent place, a commute that wasn't kept has to be said. An empty list stays, as only forgetting everything removes it. */
function keep(store: KeyValue | null, saved: Saved): Saved {
  if ("problem" in saved) return saved;
  try {
    if (!store || isAway()) return { problem: "storage" };
    store.setItem(COMMUTES_KEY, JSON.stringify(saved.commutes));
    return saved;
  } catch {
    return { problem: "storage" };
  }
}

// Both read the list again first, as another tab may have changed it.
export const saveCommute = (store: KeyValue | null, commute: Commute): Saved => keep(store, putCommute(loadCommutes(store), commute));
export const deleteCommute = (store: KeyValue | null, id: string): Saved => keep(store, { commutes: removeCommute(loadCommutes(store), id) });
