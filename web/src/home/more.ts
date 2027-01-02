// The screens beyond the home, a stop and planning a trip, which the home itself puts together. Each has a file of its own: see screens.ts.
import type { Commutes } from "./commutes";
import type { RideScreen } from "./ride-screen";
import type { Page, Screens } from "./screens";
import { shareScreen } from "./share";

/** `ride` is the trip under way, which goes on while its screens are closed. */
export const moreScreens = (page: Page, ride: RideScreen, commutes: Commutes) => ({ ...ride.screens, ...commutes.screens, share: shareScreen(page, ride) }) satisfies Omit<Screens, "home" | "both" | "detail" | "plan" | "trips" | "trip" | "account">;
