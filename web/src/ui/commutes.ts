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

export const sameCommute = (a: Commute, b: Commute) => JSON.stringify(a) === JSON.stringify(b);
/** `changed` is for one that another tab has edited or deleted since the rider opened it. */
type Kept = Saved | { problem: "changed" };
// Both read the list again first, as another tab may have changed it. `was` is the commute as the rider knew it.
/** Adds a new one, or edits `was`. */
export function saveCommute(store: KeyValue | null, commute: Commute, was?: Commute): Kept {
  const list = loadCommutes(store);
  return was && !list.some((c) => sameCommute(c, was)) ? { problem: "changed" } : keep(store, putCommute(list, commute));
}
export function deleteCommute(store: KeyValue | null, was: Commute): Kept {
  const list = loadCommutes(store);
  return list.some((c) => sameCommute(c, was)) ? keep(store, { commutes: removeCommute(list, was.id) }) : { problem: "changed" };
}
