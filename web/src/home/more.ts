// The screens beyond the home and a stop. Each has a file of its own: see screens.ts.
import type { RideScreen } from "./ride-screen";
import type { Page, Screens } from "./screens";
import { shareScreen } from "./share";

/** `ride` is the trip under way, which goes on while its screens are closed. */
export const moreScreens = (page: Page, ride: RideScreen) => ({ ...ride.screens, share: shareScreen(page, ride) }) satisfies Omit<Screens, "home" | "both" | "detail" | "account">;
