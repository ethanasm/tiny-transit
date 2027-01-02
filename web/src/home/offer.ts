// Where the free map hands over to the offer and the account. A stand-in for the new screens: it opens today's.
import { account } from "../ui/session";

export interface Offer {
  /** The server has given this browser a pass. */
  onPass: () => void;
  /** Closed without one. */
  onDismiss: () => void;
}

const app = () => document.getElementById("app")!;
// It opens the plans, or the sign-in for someone who has yet to do that.
const plans = () => void account().then((a) => a.start(app(), { signin: null, subscribe: "cancelled" }));

export function openOffer(_offer: Offer): void { plans(); }
export function openAccount(): void { plans(); }
