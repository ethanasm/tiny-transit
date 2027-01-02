// Where the free map hands over to the offer and the account. A stand-in for the new screens: it opens today's.
import { type Outcome, account } from "../ui/session";

export interface Offer {
  /** The server has given this browser a pass. */
  onPass: () => void;
  /** Closed without one. */
  onDismiss: () => void;
}

const app = () => document.getElementById("app")!;
// It opens the plans, or the sign-in for someone who has yet to do that.
const plans = (outcome: Outcome = { signin: null, subscribe: "cancelled" }) => void account().then((a) => a.start(app(), outcome));

export function openOffer(_offer: Offer): void { plans(); }
/** `outcome` is what the address says on the way back from signing in or paying. */
export function openAccount(outcome?: Outcome): void { plans(outcome); }
