// What the map asks of the account: the offer over it, and the account's pages. Nothing else of theirs is the map's business.
import type { Outcome } from "../ui/session";
import type { Access } from "./account/access";

export interface OfferAsk {
  /** The server lets this browser in, without the page having been left. */
  onPass?: () => void;
  /** Closed without a subscription, also by the browser's Back, which has then opened the page before. */
  onDismiss?: () => void;
}

let access: Access | undefined;
export const setAccess = (to: Access) => void (access = to);

/** Shows the plans over the map, which stays as it is. */
export const openOffer = (ask: OfferAsk = {}): void => access?.openOffer(ask);
/** The account, or what came of the sign-in or payment that someone has just come back from. */
export const openAccount = (back: Partial<Outcome> = {}): void => void (back.signin || back.subscribe ? access?.start({ signin: null, subscribe: null, ...back }) : access?.openAccount());
