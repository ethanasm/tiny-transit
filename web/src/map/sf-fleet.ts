import { type LineInfo, type LineSelection, carsFor, colorFor, followers, liveSeconds } from "@tms/shared";
import { cityFilter, busAgency, muniTypes, regional, type MapFilter } from "./agencies";
import { Track, carPositions } from "../motion/track";
import { badgeLabel } from "../ui/format";
import { type BusNetwork, type Fix, type Mode, type Network, FULL_SPRITES, VEHICLE_DETAIL, clamp, isStreetRail, modes, opacity } from "./sf";
import type { Pt } from "./view";

export type Service = Mode | "bus";
type Pose = Pt & { angle: number };
type Placement = { track: Track; s: number; sign: number };
type Journey = {
  fix: Fix;
  mode: Service;
  track?: Placement;
  from?: number;
  start: number;
  duration: number;
  direct?: Pose;
};
export const POLL_MS = 15_000;
/** The same, with buses. The planner lists them at stops but doesn't plan trips on them. */
export const hiddenModes = (hidden: ReadonlySet<MapFilter>) => [...excludedModes(hidden), ...(hidden.has("bus") ? ["bus"] : [])];
/** The city planner's modes that are hidden on the maps. */
export const excludedModes = (hidden: ReadonlySet<MapFilter>) => (Object.keys(modes) as Mode[]).filter(mode => hidden.has(cityFilter(mode, "")));
const radians = Math.PI / 180;
const forward = (angle: number, bearing: number) => Math.cos((angle - bearing) * radians) > .1;

export type LineLookup = (key: Pick<LineInfo, "agency" | "line">) => Pick<LineInfo, "color" | "textColor"> | undefined;

export function lineBadge(line: string, mode: Service, lineOf: LineLookup, service?: Fix["service"]) {
  if (mode === "bus") {
    const operator = busAgency(line);
    if (operator !== "muni") return { text: line.slice(3), bg: regional[operator].color, fg: "#fff", operator } as const;
  }
  if (mode === "train") {
    // Distinguish stopping patterns by both shape and color, including
    // reports without a matching scheduled service.
    switch (service) {
      case "Local": return { text: "CT•", bg: "#c82032", fg: "#fff" };
      case "Limited": return { text: "CT›", bg: "#b23c18", fg: "#fff" };
      case "Express": return { text: "CT»", bg: "#a00f43", fg: "#fff" };
      default: return { text: "CT", bg: "#c21e2d", fg: "#fff" };
    }
  }
  // The GTFS cable routes share the F's gold. Give them their own color
  // on All SF, including the vehicle card and highlighted path.
  if (mode === "cable") return { text: line, bg: "#794796", fg: "#fff" };
  const agency = mode === "bart" ? "bart" : "muni";
  // Use the same GTFS pair as Market Street. Only fall back for routes
  // outside the corridor, which are absent from the planner's line index.
  const info = lineOf({ agency, line });
  return {
    text: badgeLabel({ agency, line }),
    bg: info?.color ?? colorFor(agency, line),
    fg: info?.textColor ?? (mode === "bart" || mode === "f" ? "#10131b" : "#fff"),
  };
}

function nearest(tracks: Track[], pose: Pose): Placement | undefined {
  let best: Placement | undefined;
  let score = 1; // the feed has already snapped each fix to a route
  for (const track of tracks) {
    const { s } = track.locate(pose);
    const p = track.pointAt(s);
    const alignment = Math.cos((track.angleAt(s) - pose.angle) * radians);
    const distance = Math.hypot(p.x - pose.x, p.y - pose.y) + .1 * (1 - alignment);
    if (distance >= score) continue;
    score = distance;
    best = { track, s, sign: alignment >= 0 ? 1 : -1 };
  }
  return best;
}

function carLength(mode: Service, scale: number, count: number) {
  if (count > 1) return clamp(2 * scale, clamp(3 * scale, 6, 14), 125);
  return clamp(9 * scale, 12, Math.max(mode === "bus" || mode === "cable" ? 32 : 52, (mode === "bus" ? 1 : 1.8) * scale));
}

function position(journey: Journey, ms: number) {
  const { track, start, from } = journey;
  if (!track || from === undefined) return track?.s;
  return from + (track.s - from) * clamp((ms - start) / journey.duration, 0, 1);
}

const inMotion = (journey: Journey, now: number, ms: number, reduce: boolean) => !reduce && opacity(now - journey.fix.time, journey.fix.line) === 1 &&
  (journey.from !== undefined || !!journey.direct) && ms < journey.start + journey.duration;

function directPose(journey: Journey, ms: number) {
  const { direct, fix, start, duration } = journey;
  if (!direct) return fix;
  const t = clamp((ms - start) / duration, 0, 1);
  const turn = ((fix.angle - direct.angle + 540) % 360) - 180;
  return {
    x: direct.x + (fix.x - direct.x) * t,
    y: direct.y + (fix.y - direct.y) * t,
    angle: direct.angle + turn * t,
  };
}

/** Interpolate on the route between known fixes, never predict past the
 * latest one. Track lookup happens on feed changes, not on animation frames. */
export class CityFleet {
  private readonly routes = new Map<string, (Network | BusNetwork)["routes"][number]>();
  private leader?: string;
  /** Those either side of the selected vehicle on its line. */
  private near = new Set<string>();
  private tracks = new Map<string, Track[]>();
  private services = new Map<string, Service>();
  private journeys = new Map<string, Journey>();
  /** Station and journey filters apply to drawing, label reservations and hit testing together. */
  focus?: ReadonlySet<string>;
  /** The scale streetcars and cable cars appear at. The page keeps it in step with the camera's. */
  streetRail = 1;
  /** The buses that `focus` picks out show from any scale. */
  focusBuses = false;
  /** How many of each kind `frame` showed last, for tests to compare maps by. */
  shown = "";
  readonly busNames = new Map<string, string>();

  constructor(private readonly data: Network, public hidden: ReadonlySet<MapFilter> = new Set()) { this.addRoutes(data); }

  addRoutes(data: Network | BusNetwork) {
    for (const route of data.routes) {
      this.routes.set(route.line, route);
      this.services.set(route.line, "mode" in route ? route.mode : "bus");
      if ("name" in route) this.busNames.set(route.line, route.name);
      this.tracks.set(route.line, route.paths.filter((ps) => ps.length >= 2)
        .map((ps) => new Track(ps.map(([x, y]) => ({ x, y })))));
    }
  }

  get(id: string) { return this.journeys.get(id); }
  route(line: string) { return this.routes.get(line); }

  /** Where the front of a vehicle is drawn now. */
  at(id: string, now: number, ms: number, reduce: boolean): Pt | undefined {
    const journey = this.journeys.get(id);
    if (!journey) return;
    const { track } = journey;
    const moving = inMotion(journey, now, ms, reduce);
    if (moving && journey.direct) return directPose(journey, ms);
    return track ? track.track.pointAt(moving ? position(journey, ms)! : track.s) : journey.fix;
  }

  // Cache the selection for both layout and painting. Recompute only on
  // taps, geometry loads and polls, never per animation frame.
  select(fix: Fix | undefined, now: number): LineSelection | undefined {
    this.leader = fix?.id;
    this.near.clear();
    if (!fix) return;
    const route = this.routes.get(fix.line);
    if (!route) return;
    const sameLine = [...this.journeys.values()].filter(j => j.fix.line === fix.line).map(j => j.fix);
    const selection = followers(route, this.data.stops, sameLine, fix.id, now);
    for (const id of [...selection.ids, ...selection.ahead]) this.near.add(id);
    return selection;
  }

  update(fixes: Fix[], now: number, ms: number, reduce: boolean) {
    const next = new Map<string, Journey>();
    for (const fix of fixes) {
      const mode = fix.mode ?? this.services.get(fix.line);
      if (!mode || !opacity(now - fix.time, fix.line)) continue;
      const prev = this.journeys.get(fix.id);
      // Polls can repeat the same fix, especially while the service is
      // between GPS updates. Keep the existing animation clock.
      const sameTrip = prev?.fix.line === fix.line && prev.fix.destination === fix.destination;
      const repeated = sameTrip && prev.fix.time === fix.time &&
        prev.fix.x === fix.x && prev.fix.y === fix.y && prev.fix.angle === fix.angle;
      if (repeated && (prev.track || !this.tracks.has(fix.line))) {
        next.set(fix.id, { ...prev, fix });
        continue;
      }
      const track = nearest(this.tracks.get(fix.line) ?? [], fix);
      const cold = !prev || repeated;
      const prior = cold ? fix.previous : sameTrip ? prev.fix : undefined;
      const interval = prior ? fix.time - prior.time : 0;
      const duration = cold || mode === "bart" ? POLL_MS : clamp(interval * 500, POLL_MS, 90_000);
      const journey: Journey = { fix, mode, track, start: ms, duration };
      if (!reduce && prior && now - fix.time < liveSeconds(fix.line) && interval <= 300 &&
          (interval > 0 || mode === "bart" && interval === 0)) {
        // On first open show only the end of the approach, so a vehicle
        // never starts blocks away from the last reported position.
        let start: Pose = prior;
        if (!cold && prev) start = prev.track && !prev.direct ?
          { ...prev.track.track.pointAt(position(prev, ms)!), angle: prev.fix.angle } : directPose(prev, ms);
        if (track) {
          const from = track.track.locate(start).s;
          const p = track.track.pointAt(from);
          const advance = (track.s - from) * track.sign;
          // BART estimates use the arrival feed timestamp even while the
          // inferred position changes. Allow a poll interval of progress.
          const seconds = mode === "bart" ? Math.max(15, interval) : interval;
          const reverse = track.sign < 0 ? 180 : 0;
          if (Math.hypot(start.x - p.x, start.y - p.y) < 1 && advance > .01 && advance <= Math.min(700, 4 * seconds + 5) &&
              forward(start.angle, track.track.angleAt(from) + reverse) && forward(fix.angle, track.track.angleAt(track.s) + reverse)) {
            journey.from = cold ? track.s - track.sign * Math.min(10, advance * .12) : from;
          }
        }
        // Bus paths may be split at junctions or still downloading.
        // Blend short gaps, but don't animate long jumps across blocks.
        const gap = Math.hypot(start.x - fix.x, start.y - fix.y);
        const bearing = Math.atan2(fix.x - start.x, start.y - fix.y) / radians;
        if (mode === "bus" && journey.from === undefined && gap > .01 && gap < 18 &&
            forward(start.angle, bearing) && forward(fix.angle, bearing)) {
          journey.direct = cold ? { x: fix.x + (start.x - fix.x) * .12, y: fix.y + (start.y - fix.y) * .12, angle: fix.angle } : start;
          journey.duration = clamp(gap * 500, 1000, 6000);
        }
      }
      next.set(fix.id, journey);
    }
    this.journeys = next;
  }

  /** Streetcars and cable cars wait for a closer zoom, unless a station or trip
   * picked them out or the rider has hidden the trains that would fill the wide view. */
  showsStreetRail(scale: number) {
    return scale >= this.streetRail || !!this.focus || (["metro", "bart", "caltrain"] as const).every(mode => this.hidden.has(mode));
  }

  *frame(now: number, ms: number, scale: number, reduce: boolean, selected?: string, filter?: Mode) {
    // Don't leave an empty city overview when the rider isolates regional buses.
    const regionalOnly = this.hidden.has("bart") && this.hidden.has("caltrain") && muniTypes.every(mode => this.hidden.has(mode));
    const buses = regionalOnly || scale >= VEHICLE_DETAIL || (!!this.focus && this.focusBuses);
    const streetRail = this.showsStreetRail(scale), shown: Partial<Record<Service, number>> = {};
    for (const journey of this.journeys.values()) {
      const { fix, mode, track } = journey;
      if (this.hidden.has(cityFilter(mode, fix.line))) continue;
      if (this.focus && !this.focus.has(fix.id)) continue;
      // A selected bus and the vehicles either side of it remain visible at city scale.
      if (filter && mode !== filter) continue;
      if (selected !== undefined) {
        if (fix.id !== selected && (this.leader !== selected || !this.near.has(fix.id) || now - fix.time >= liveSeconds(fix.line))) continue;
      } else if (!filter && (mode === "bus" ? !buses : isStreetRail(mode) && !streetRail)) continue;
      const alpha = opacity(now - fix.time, fix.line);
      if (!alpha) continue;
      const moving = inMotion(journey, now, ms, reduce);
      const s = moving ? position(journey, ms) : track?.s;
      // Caltrain reports one GPS position for the full seven-car set.
      const count = scale < FULL_SPRITES ? 1 : mode === "train" ? 7 : mode === "bart" ? carsFor("bart", fix.line) : 1;
      const length = carLength(mode, scale, count);
      let cars: Pose[] = [fix];
      if (moving && journey.direct) cars = [directPose(journey, ms)];
      else if (track && s !== undefined) {
        // Leave room for adjacent coaches to pivot without touching.
        const gap = mode === "train" ? clamp(length * .055, 1.5, 5) : 1;
        const spacing = (length + gap) / scale;
        // Track.pointAt extrapolates past either end. As a train leaves a
        // terminus, reveal each coach only once its centre is on the line.
        const available = track.sign > 0 ? s : track.track.length - s;
        const onTrack = Math.min(count, 1 + Math.floor(Math.max(0, available) / spacing));
        if (track.sign > 0) cars = carPositions(track.track, s, onTrack, spacing);
        else cars = carPositions(track.track, s + (onTrack - 1) * spacing, onTrack, spacing)
          .reverse().map((p) => ({ ...p, angle: (p.angle + 180) % 360 }));
      }
      shown[mode] = (shown[mode] ?? 0) + 1;
      yield { fix, mode, cars, length, alpha, moving };
    }
    this.shown = Object.entries(shown).sort().map(([mode, n]) => `${mode} ${n}`).join();
  }
}
