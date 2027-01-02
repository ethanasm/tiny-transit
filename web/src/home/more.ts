// The screens beyond the home and a stop. Each has a file of its own: see screens.ts.
import type { Page, Screens } from "./screens";

export const moreScreens = (_page: Page) => ({}) satisfies Omit<Screens, "home" | "both" | "detail" | "account">;
