import { endRides } from "../data/ride-link";

/** Set once someone has signed in here, so that the page knows to offer their account. */
export const ACCOUNT_KEY = "tt-account";
/** Where both maps keep the places used last. They go when someone signs out, as the next rider here may be someone else. */
export const RECENTS_KEY = "tiny-transit:recent-places";
/** Where a rider's commutes are kept, on this device alone. They go with the recent places. */
export const COMMUTES_KEY = "tiny-transit:commutes";
/** The ride links made here that are still open, with the keys that end them. */
export const RIDES_KEY = "tiny-transit:shared-rides";
/** What Metro Board shows on this device: its stop or commute, and its view of the map. */
export const BOARD_VIEW_KEY = "tiny-transit:board-view";
/** The trip that a rider has started, until they finish or stop it. */
export const ACTIVE_TRIP_KEY = "tiny-transit:active-trip";
/** Set to "1" by a rider who wants less motion here than the device asks for. */
export const MOTION_KEY = "tiny-transit:reduce-motion";
export const PLACE_KEYS = [RECENTS_KEY, COMMUTES_KEY, RIDES_KEY, BOARD_VIEW_KEY, ACTIVE_TRIP_KEY];
/** When a rider's places were last forgotten here. A page that started before then may still show their trip. */
export const FORGOTTEN_KEY = "tt-forgotten";

/** Where someone has been is not for whoever uses this browser next. Pages already open start again once they see it. */
export function forgetPlaces(): void {
  try {
    // Nobody could end them once their keys are gone.
    void endRides(localStorage, 0);
    for (const key of PLACE_KEYS) localStorage.removeItem(key);
    localStorage.setItem(FORGOTTEN_KEY, String(Date.now()));
  } catch {
    // The browser keeps nothing for us, or has no room: the places are gone either way.
  }
}

let away = false;
const last: (() => void)[] = [];
/** Runs `tell` as the page leaves the last rider behind, for what only the page itself knows of them. */
export const whenAway = (tell: () => void) => void last.push(tell);
/** This page is on its way out, so what it still finds out isn't kept. */
export const isAway = () => away;
/** Until the next page is there, this one shows nothing of the last rider's and takes no more places from it. */
export function putAway(): void {
  away = true;
  for (const tell of last.splice(0)) tell();
  document.body.inert = true;
  // Some parts set their own visibility, and an open dialog ignores the page's opacity.
  Object.assign(document.body.style, { visibility: "hidden", opacity: "0" });
}
