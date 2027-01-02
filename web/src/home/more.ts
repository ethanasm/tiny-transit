// The screens beyond the home and a stop. Each has a file of its own: see screens.ts.
import type { RideScreen } from "./ride-screen";
import type { Page, Screens } from "./screens";

/** `ride` is the trip under way, which goes on while its screens are closed. */
export const moreScreens = (_page: Page, ride: RideScreen) => ({ ...ride.screens }) satisfies Omit<Screens, "home" | "both" | "detail" | "account">;
