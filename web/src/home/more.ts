// The screens beyond the home and a stop. Each has a file of its own: see screens.ts.
import { searchScreen, stationScreen, vehicleScreen } from "./free";
import type { RideScreen } from "./ride-screen";
import type { Page, Screens } from "./screens";
import { serviceScreen } from "./service-screen";
import { shareScreen } from "./share";
import { spacingScreen } from "./spacing";

/** `ride` is the trip under way, which goes on while its screens are closed. */
export const moreScreens = (page: Page, ride: RideScreen) => ({
  service: serviceScreen(page),
  spacing: spacingScreen(page),
  ...ride.screens,
  share: shareScreen(page, ride),
  station: stationScreen(page),
  vehicle: vehicleScreen(page),
  search: searchScreen(page),
}) satisfies Omit<Screens, "home" | "both" | "detail" | "permit" | "nowhere" | "manual" | "account">;
