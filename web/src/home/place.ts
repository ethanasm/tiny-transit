// On the way to knowing where the rider is: asking, why it didn't work, and choosing a point instead.
import { choice, main, sheetOf, soft, under } from "./explore";
import type { Page, Screen, View } from "./screens";

export type Whereabouts = "ask" | "finding" | "off" | "outside" | "unknown";
/** What these pages need from the one that watches the rider's place. */
export interface Locator {
  readonly is: Whereabouts | undefined;
  /** The last try didn't work either. */
  readonly tried: boolean;
  /** There was no stop near the chosen point. */
  readonly far: boolean;
  watch(): void;
  /** Takes the middle of the map. */
  choose(): void;
}

const FINDING = '<p class="h-none" role="status">Finding you…</p>';
const TITLES = { off: "Location is off", outside: "You’re outside San Francisco", unknown: "Location unavailable" };

export const placeScreens = (page: Page, place: Locator): { permit: Screen<View<"permit">>; nowhere: Screen<View<"nowhere">>; manual: Screen<View<"manual">> } => ({
  permit: {
    html: () => sheetOf(`${page.head("Find nearby stops", under("Use your location only while the map is open."), true)}<p class="h-copyline">Your position stays on this device. Ride links never include it.</p>
      ${place.is === "finding" ? FINDING : main(page.act("h-allow", place.watch), "Allow while using")}${soft(page.act("h-deny", () => page.swap({ is: "nowhere", why: "off" })), "Choose a stop instead")}`),
    scene: () => page.around(),
  },
  nowhere: {
    html: ({ why }) => sheetOf(`${page.head(TITLES[why], under("You can still explore the whole city."), true)}
      ${main(page.act("h-manually", () => page.go({ is: "search", query: "" }, "h-manually")), "Search manually")}${place.is === "finding" ? FINDING : choice(page.act("h-again", place.watch), "locate", "Try location again", place.tried ? "Still no location. Your browser’s settings may block it." : "")}
      ${choice(page.act("h-point", () => page.go({ is: "manual" }, "h-point")), "compass", "Choose a point on the map")}`),
    scene: () => page.around(),
  },
  manual: {
    html: () => sheetOf(`${page.head("Start from the map", under("Move the map to set your starting point."), true)}${place.far ? '<p class="h-none" role="status">No stops are near this point. Move the map over the city.</p>' : ""}${main(page.act("h-point-here", place.choose), "Use this point")}`),
    scene: () => ({ ...page.around(), choosing: true }),
  },
});
