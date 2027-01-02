// The screens beyond the home and a stop. Each has a file of its own: see screens.ts.
import { searchScreen, stationScreen, vehicleScreen } from "./free";
import type { RideScreen } from "./ride-screen";
import type { Page, Screens } from "./screens";
import { shareScreen } from "./share";

/** `ride` is the trip under way, which goes on while its screens are closed. */
export const moreScreens = (page: Page, ride: RideScreen) => ({
  ...ride.screens,
  share: shareScreen(page, ride),
  station: stationScreen(page),
  vehicle: vehicleScreen(page),
  search: searchScreen(page),
}) satisfies Omit<Screens, "home" | "both" | "detail" | "permit" | "nowhere" | "manual" | "account">;
