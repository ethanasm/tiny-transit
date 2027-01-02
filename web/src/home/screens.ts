// What can open over the home's map, and how to add to it:
// 1. Add its name to Views, with what it is of.
// 2. Write `export const ...Screen = (page: Page): Screen<View<"...">>` in a file of its own, with its styles.
// 3. Add it to more.ts, and open it with page.go() or, from the home and a stop, with go() in home.ts.
import type { CityPlanner } from "../data/city";
import type { BusRoute, Fix, Network } from "../map/sf";
import type { Place, Point } from "@tms/shared/city-planner";
import type { Scene } from "./map";
import type { Poll } from "./poll";
import type { Service } from "./service";
import type { Fresh, Row } from "./times";

export type Named = Point & { name: string };
export type RowId = Pick<Row, "key" | "line" | "mode" | "sign" | "direction">;

/** What each view is of. It goes into the browser's history, so it is plain data, and the rider's times don't belong in it. */
export interface Views {
  home: object;
  /** Both ways from a stop. */
  both: { stop: Named };
  /** One way from it. */
  detail: { stop: Named; row: RowId };
}
export type ViewName = keyof Views;
export type View<K extends ViewName = ViewName> = { [N in K]: { is: N } & Views[N] }[K];

export interface Screen<V = View> {
  /** What is in the list, which starts with an h1. It is asked for every five seconds, and elements with an id stay. */
  html(view: V): string;
  /** What the map shows with it. */
  scene(view: V): Scene;
  /** What stands above the credits. */
  foot?(view: V): string;
  /** Works out what changes with the time, the feed and the place. Left out while `page.checking`. */
  refresh?(view: V): void;
  /** Leaves out what the browser's history shouldn't hold, such as a stop's times. */
  kept?(view: V): V;
  /** Asked for only while this is open and the page is looked at. */
  polls?: readonly Pick<Poll<unknown>, "keep" | "start" | "stop">[];
  /** The marker on the map, if it does anything here. */
  pressPin?(view: V): void;
  /** A vehicle on the map, by its id. False for what the page does with it anyway. */
  pressVehicle?(view: V, vehicle: string, origin: string): boolean;
}
export type Screens = { [K in ViewName]: Screen<View<K>> };

/** What the page does for its screens, and what it knows. Everything that is known can change between two calls. */
export interface Page {
  /** Opens a view. The browser's Back, and the page's, return to this one with its scroll, its map and the focus on `origin`, an id. */
  go(next: View, origin: string): void;
  back(): void;
  /** The attributes of a button that does this. The id has to stay the same for as long as it means the same. */
  act(id: string, press: () => void): string;
  /** The title, with the button that leaves. `under` is html. */
  head(title: string, under: string): string;
  /** Draws it all again, after something that a screen knows has changed. */
  update(): void;
  pop(title: string, body: string): void;
  /** Fetches live data, with the rider's pass. */
  live<T>(url: string): Promise<T>;
  /** The server's time, in Unix seconds. */
  now(): number;
  readonly city: CityPlanner;
  readonly network: Network;
  /** Empty until they have loaded. */
  readonly buses: readonly BusRoute[];
  readonly fixes: readonly Fix[];
  readonly fresh: Fresh;
  readonly service: Service | undefined;
  readonly me: Place | undefined;
  /** The rider is back after a while, and the feed hasn't answered yet: no old minutes, and not "unavailable" either. */
  readonly checking: boolean;
}
