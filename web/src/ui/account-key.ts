/** Set once someone has signed in here, so that the page knows to offer their account. */
export const ACCOUNT_KEY = "tt-account";
/** Where both maps keep the places used last. They go when someone signs out, as the next rider here may be someone else. */
export const RECENTS_KEY = "tiny-transit:recent-places";
/** Where a rider's commutes are kept, on this device alone. They go with the recent places. */
export const COMMUTES_KEY = "tiny-transit:commutes";
/** The ride links made here that are still open, with the keys that end them. */
export const RIDES_KEY = "tiny-transit:shared-rides";
export const PLACE_KEYS = [RECENTS_KEY, COMMUTES_KEY, RIDES_KEY];
/** Sent on the page when its recent places are gone. */
export const FORGOTTEN = "tt:places-forgotten";
