// What can open over the home's map, and how to add to it:
// 1. Add its name to Views, with what it is of.
// 2. Write `export const ...Screen = (page: Page): Screen<View<"...">>` in a file of its own, with its styles.
// 3. Add it to more.ts, and open it with page.go() or, from the home and a stop, with go() in home.ts.
import type { CityPlanner } from "../data/city";
import type { BusRoute, Fix, Network } from "../map/sf";
import type { Place, Point } from "@tms/shared/city-planner";
import type { PageId } from "./account/access";
import type { Scene } from "./map";
import type { Ask as TripAsk, Route } from "./plan";
import type { Choice } from "./when";
import type { RideViews } from "./ride-screen";
import type { ShareViews } from "./share";
import type { Service } from "./service";
import type { Fresh, Row } from "./times";

export type Named = Point & { name: string };
export type RowId = Pick<Row, "key" | "line" | "mode" | "sign" | "direction">;

/** What each view is of. It goes into the browser's history, so it is plain data, and the rider's times don't belong in it. */
export interface Views extends RideViews, ShareViews {
  home: object;
  /** Both ways from a stop. */
  both: { stop: Named };
  /** One way from it. */
  detail: { stop: Named; row: RowId };
  /** Where a trip goes from and to, which the rider may still be filling in. */
  plan: { ask: Partial<TripAsk> };
  /** The ways to go. */
  trips: { ask: TripAsk };
  /** One of them, by its rides. At a time that the rider chose, also by when it starts, in Unix seconds. */
  trip: { ask: TripAsk; rides: Route; starts?: number };
  /** The time that a trip is for, until it is applied to the view before. */
  when: { choice: Choice };
  /** The saved commutes. */
  commutes: object;
  /** Saving one, or changing the one with this id. */
  commute: { id?: string };
  /** Everything that the agencies say about these lines, at a stop or at those near the rider. */
  service: { stop?: Named; nearby: Named[]; lines: string[] };
  /** Late, close and widely spaced vehicles of a Muni line. */
  spacing: { stop: Named; line: string };
  /** The account, signing in and the settings. */
  account: { page: PageId };
}
export type ViewName = keyof Views;
export type View<K extends ViewName = ViewName> = { [N in K]: { is: N } & Views[N] }[K];

/** Something that a screen asks the server for. */
export interface Ask<V = View, T = unknown> {
  ask(view: V): Promise<T>;
  /** Whether this view needs it. Without this, each does. */
  when?(view: V): boolean;
  /** Milliseconds from one answer to the next request. */
  every: number;
  /** Keeps the answer, or undefined when there was none. Only for the view that is still open. Call `page.update()` to show it. */
  answered(answer: T | undefined, view: V): void;
}

export interface Screen<V = View> {
  /** What is in the list, which starts with an h1. It is asked for every five seconds, and elements with an id stay. */
  html(view: V): string;
  /** What the map shows with it. */
  scene(view: V): Scene;
  /** What stands above the credits. */
  foot?(view: V): string;
  /** Works out what changes with the time, the feed and the place. While `page.checking` that is only once, as it opens. */
  refresh?(view: V): void;
  /** Leaves out what the browser's history shouldn't hold, such as a stop's times. */
  kept?(view: V): V;
  /**
   * Asked for only while this is open and the page is looked at, and at once for each view that opens. Declare
   * each on its own, `const trains: Ask<View<"...">, Trains> = {...}`, so that its answer has a type.
   */
  asks?: readonly Ask<V, any>[];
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
  /** The attributes of a button in the list that does this. Not in a dialog, whose buttons outlive the list's. The id has to stay the same for as long as it means the same. */
  act(id: string, press: () => void): string;
  /** The title, with the button that leaves. `under` is html. */
  head(title: string, under: string): string;
  /** Draws it all again, after something that a screen knows has changed. */
  update(): void;
  /** Opens a dialog, and returns what holds `body`, for what its buttons do. It is gone once another opens. */
  pop(title: string, body: string): HTMLElement;
  /** Works out an open stop's rows, for a screen's refresh. */
  list(stop: Named): readonly Row[];
  /** The map for an open stop: all that `list` found, or one line of it. */
  sceneAt(stop: Named, line?: string): Scene;
  /** The home's map. */
  home(): Scene;
  /** Fetches live data, with the rider's pass. */
  live<T>(url: string): Promise<T>;
  /** The server's time, in Unix seconds. */
  now(): number;
  /** What the browser keeps, if it keeps anything. */
  readonly store: Storage | null;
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
