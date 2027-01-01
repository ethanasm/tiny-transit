/** Set once someone has signed in here, so that the page knows to offer their account. */
export const ACCOUNT_KEY = "tt-account";
/** Where both maps keep the places used last. They go when someone signs out, as the next rider here may be someone else. */
export const RECENTS_KEY = "tiny-transit:recent-places";
/** Sent on the page when its recent places are gone. */
export const FORGOTTEN = "tt:places-forgotten";
