// Whose page this is: the parts that every version of the signed-in page shares.
import { whenPassed } from "../data/access";
import { ACCOUNT_KEY, FORGOTTEN_KEY, forgetPlaces, isAway, putAway } from "./account-key";

export interface Outcome { signin: string | null; subscribe: string | null }

/** When the last rider's places were forgotten, for `leaveWhenForgotten` and for what the page's history holds. */
export function openSession(store: Storage | null, { signin }: Outcome): string {
  // Signed in where the last session ran out without a sign-out: this may be someone else.
  if ((signin === "ok" || signin === "new") && store?.getItem(ACCOUNT_KEY)) forgetPlaces();
  return store?.getItem(FORGOTTEN_KEY) ?? "";
}

/**
 * Another tab signed out, found the session over or has someone else signed in. This page still has the
 * last rider's trip, search and view of the map, and so does one that Back brings up as it was.
 */
export function leaveWhenForgotten(store: Storage | null, forgotten: string): void {
  const startAgain = () => {
    if (isAway() || (store?.getItem(FORGOTTEN_KEY) ?? "") === forgotten) return;
    putAway();
    location.replace("/");
  };
  addEventListener("storage", startAgain);
  addEventListener("pageshow", startAgain);
  // A page that slept may not have heard of it.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) startAgain();
  });
}

const RETURN_KEY = "tt-return";
/** The payment page sends everyone back to the plain address, so this tab keeps the one it left from. */
export function returnHere(): void {
  try {
    sessionStorage.setItem(RETURN_KEY, location.search);
  } catch {
    // They come back to the ordinary page.
  }
}
/** The address's query, with what it was before the payment page that this browser has just come back from. */
export function returned(): URLSearchParams {
  const now = new URLSearchParams(location.search);
  try {
    const left = sessionStorage.getItem(RETURN_KEY), subscribe = now.get("subscribe");
    sessionStorage.removeItem(RETURN_KEY);
    if (!left || !subscribe) return now;
    const before = new URLSearchParams(left);
    before.set("subscribe", subscribe);
    history.replaceState(history.state, "", `/?${before}`);
    return before;
  } catch {
    return now;
  }
}

/** What the new home puts in the address's `home` when it sends someone without a subscription to the older page. */
export const HANDED_OVER = "demo";
/** Everyone who has signed in here gets the new home, where the browser keeps that they did. /?home=old is the older one, /?home=market its map of Market Street, and so is the demo. */
export function getsNewHome(params: URLSearchParams): boolean {
  if (params.has("fixture")) return false;
  const home = params.get("home");
  if (home === "new" || home === "free") return true;
  if (home !== null || params.has("demo") || params.has("board")) return false;
  if (["ok", "new"].includes(params.get("signin") ?? "")) return true;
  try {
    return localStorage.getItem(ACCOUNT_KEY) !== null;
  } catch {
    return false;
  }
}

const TIMES_KEY = "tt-times";
/** Leave by, Arrive at and the choice of routes wait for the release checks of the trip planner. /?times=1 shows them in this tab, and /?times=0 puts them away. */
export function picksTimes(): boolean {
  try {
    const asked = new URLSearchParams(location.search).get("times");
    if (asked !== null) sessionStorage.setItem(TIMES_KEY, asked);
    return sessionStorage.getItem(TIMES_KEY) === "1";
  } catch {
    return false;
  }
}

/** Its script loads only for someone who has signed in here before, or is turned away. */
export const account = () => import("./account");

/** A subscriber always has a way to their account, even where the browser keeps nothing for us. */
export function offerAccount(app: HTMLElement, store: Storage | null, outcome: Outcome): void {
  whenPassed(() => void account().then((a) => a.start(app, { signin: null, subscribe: null })));
  if (outcome.signin || outcome.subscribe || store?.getItem(ACCOUNT_KEY)) void account().then((a) => a.start(app, outcome));
}
