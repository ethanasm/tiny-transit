// What the map asks of the account: the offer over it, and the account's pages. Nothing else of theirs is the map's business.
import type { Access } from "./account/access";

export interface OfferAsk {
  /** The server lets this browser in, without the page having been left. */
  onPass?: () => void;
  /** Closed without a subscription. The focus is back where it was. */
  onDismiss?: () => void;
}

let access: Access | undefined;
export const setAccess = (to: Access) => void (access = to);

/** Shows the plans over the map, which stays as it is. */
export const openOffer = (ask: OfferAsk = {}): void => access?.openOffer(ask);
export const openAccount = (): void => access?.openAccount();
