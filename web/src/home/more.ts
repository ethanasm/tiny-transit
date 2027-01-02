// The screens beyond the home and a stop. Each has a file of its own: see screens.ts.
import { searchScreen, stationScreen, vehicleScreen } from "./free";
import type { Page, Screens } from "./screens";

export const moreScreens = (page: Page) => ({
  station: stationScreen(page),
  vehicle: vehicleScreen(page),
  search: searchScreen(page),
}) satisfies Omit<Screens, "home" | "both" | "detail" | "permit" | "nowhere" | "manual">;
