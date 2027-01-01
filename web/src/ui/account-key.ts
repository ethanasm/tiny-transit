/** Set once someone has signed in here, so that the page knows to offer their account. */
export const ACCOUNT_KEY = "tt-account";
/** Where both maps keep the places used last. They go when someone signs out, as the next rider here may be someone else. */
export const RECENTS_KEY = "tiny-transit:recent-places";
/** Where a rider's commutes are kept, on this device alone. They go with the recent places. */
export const COMMUTES_KEY = "tiny-transit:commutes";
/** When a rider's places were last forgotten here. A page that started before then may still show their trip. */
export const FORGOTTEN_KEY = "tt-forgotten";

/** Where someone has been is not for whoever uses this browser next. Pages already open start again once they see it. */
export function forgetPlaces(): void {
  try {
    localStorage.removeItem(RECENTS_KEY);
    localStorage.removeItem(COMMUTES_KEY);
    localStorage.setItem(FORGOTTEN_KEY, String(Date.now()));
  } catch {
    // The browser keeps nothing for us, or has no room: the places are gone either way.
  }
}

/** Until the next page is there, this one shows nothing of the last rider's and takes no more places from it. */
export function putAway(): void {
  document.body.inert = true;
  document.body.style.visibility = "hidden";
}
