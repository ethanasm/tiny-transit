// The screens beyond the home, a stop and planning a trip, which the home itself puts together. Each has a file of its own: see screens.ts.
import type { Commutes } from "./commutes";
import type { Page, Screens } from "./screens";

export const moreScreens = (_page: Page, commutes: Commutes) => ({ ...commutes.screens }) satisfies Omit<Screens, "home" | "both" | "detail" | "plan" | "trips" | "trip">;
