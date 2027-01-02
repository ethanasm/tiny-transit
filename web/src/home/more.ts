// The screens beyond the home, a stop and planning a trip, which the home itself puts together. Each has a file of its own: see screens.ts.
import type { Commutes } from "./commutes";
import type { RideScreen } from "./ride-screen";
import type { Page, Screens } from "./screens";
import { serviceScreen } from "./service-screen";
import { shareScreen } from "./share";
import { spacingScreen } from "./spacing";

/** `ride` is the trip under way, which goes on while its screens are closed. */
export const moreScreens = (page: Page, ride: RideScreen, commutes: Commutes) =>
  ({ service: serviceScreen(page), spacing: spacingScreen(page), ...ride.screens, ...commutes.screens, share: shareScreen(page, ride) }) satisfies Omit<Screens, "home" | "both" | "detail" | "plan" | "trips" | "when" | "trip" | "account">;
