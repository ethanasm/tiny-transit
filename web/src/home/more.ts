// The screens beyond the home and a stop. Each has a file of its own: see screens.ts.
import type { Page, Screens } from "./screens";
import { serviceScreen } from "./service-screen";
import { spacingScreen } from "./spacing";

export const moreScreens = (page: Page) => ({ service: serviceScreen(page), spacing: spacingScreen(page) }) satisfies Omit<Screens, "home" | "both" | "detail">;
