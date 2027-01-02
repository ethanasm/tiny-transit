// What can open over the home's map, and how to add to it:
// 1. Add its name to Views, with what it is of.
// 2. Write `export const ...Screen = (page: Page): Screen<View<"...">>` in a file of its own, with its styles.
// 3. Add it to more.ts, and open it with page.go() or, from the home and a stop, with go() in home.ts.
import type { CityPlanner } from "../data/city";
import type { BusRoute, Fix, Network } from "../map/sf";
import type { Place, Point } from "@tms/shared/city-planner";
import type { Finder, Stop } from "./finder";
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
  both: { stop: Named; /** One kind of line at a station, on the free map. */ only?: string };
  /** One way from it. */
  detail: { stop: Named; row: RowId };
  /** A station's lines, on the free map. */
  station: { stop: Named };
  /** Without an `id` it is the line's nearest one, once there is one. `loose` is after the map was dragged off it. */
  /** `opened` is the one that was opened first, before going along the line to others, and with `all` the whole line is listed. */
  vehicle: { id: string; line: string; follow?: boolean; loose?: boolean; opened?: string; all?: boolean };
  search: { query: string };
  /** Asking for the rider's place, why it isn't known, and choosing a point instead. */
  permit: object;
  nowhere: { why: "off" | "outside" | "unknown" };
  manual: object;
  /** Where a trip goes from and to, which the rider may still be filling in. */
  plan: { ask: Partial<TripAsk> };
  /** The ways to go. */
  trips: { ask: TripAsk };
  /** One of them, by its rides. At a time that the rider chose, also by when it starts, in Unix seconds. With `on` it is the ride on that vehicle and no other. */
  trip: { ask: TripAsk; rides: Route; starts?: number; on?: string };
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
  /** The map was dragged. True when that changes what this shows. */
  dragged?(view: V): boolean;
  /** What gets the focus as it opens, by its id, in place of the title. */
  focus?: string;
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
  /** Puts a view in place of the open one. */
  swap(next: View): void;
  /** Opens a stop, or on the free map a station's lines. */
  openStop(stop: Named, origin: string): void;
  /** Plans a trip, to this place if there is one. */
  plan(origin: string, to?: Place): void;
  /** Plans the ride on a vehicle from its next stop to a later one. */
  ride(vehicle: string, to: Named, origin: string): void;
  /** Shows a stop close up on the map. */
  find(at: Point): void;
  /** The title, with the button that leaves. `under` is html. With `closes` that is always a cross. */
  head(title: string, under: string, closes?: boolean): string;
  /** The way to the service notices, in a page of choices. */
  noticeRow(): string;
  /** What leads to a subscription. Empty for someone who has one. */
  offerButton(): string;
  /** To what has this id, or else the title. */
  focus(id: string): void;
  /** Zooms the map in to a place. */
  close(at: Point, zoom: number): void;
  /** The map with only where the rider is. */
  around(): Scene;
  /** Asks for the vehicles again now. */
  retry(): void;
  /** Draws it all again, after something that a screen knows has changed. */
  update(): void;
  /** Opens a dialog, and returns what holds `body`, for what its buttons do. It is gone once another opens. */
  pop(title: string, body: string): HTMLElement;
  /** Works out an open stop's rows, for a screen's refresh. */
  list(stop: Named): readonly Row[];
  /** A stop's lines without times, but for the services that the rider has switched off. */
  linesAt(stop: Named): Row[];
  /** What to say of a stop that has nothing to list, when some of its services are switched off. */
  withoutHidden(stop: Named): string | undefined;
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
  /** Without a subscription: the free data has no times, and nothing may show one. */
  readonly guest: boolean;
  /** Undefined until the stops have loaded. */
  readonly finder: Finder | undefined;
  /** The stops near the rider. */
  readonly near: readonly Stop[];
  /** The middle of the map. */
  readonly middle: Point;
  /** The rider is back after a while, and the feed hasn't answered yet: no old minutes, and not "unavailable" either. */
  readonly checking: boolean;
}
