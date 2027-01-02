import { drawnArea, drawnDepth } from "./extent";
import type { Pt } from "./view";
import { liveSeconds } from "@tms/shared";

// Keep every tile, stop and vehicle on the original projection. The camera
// fits a shorter frame, with a small fog margin below Bayshore.
export const SF_ART = { width: 1500, height: 1080 };
export const SF = { width: SF_ART.width, height: 1032 };
export const SF_SOUTH = 1016;
// The Headlands and the bay share a continuous north edge.
export const SF_DRAWN = drawnArea(null, SF.width, SF_SOUTH);

export function vehicleVisibility(p: Pt, scale: number) {
  return clamp(drawnDepth(SF_DRAWN, p) / Math.min(18, 36 / scale), 0, 1);
}

export const modes = {
  metro: "Muni Metro",
  bart: "BART",
  train: "Caltrain",
  cable: "Cable car",
  f: "Streetcar",
} as const;
export type Mode = keyof typeof modes;
export interface RailRoute {
  line: string;
  agency: "muni" | "bart" | "caltrain";
  mode: Mode;
  color: string;
  paths: [number, number][][];
  directions?: number[];
}
export interface Label extends Pt { name: string }
export interface Stop extends Label { lines: string[]; major?: boolean; /** BART's code for its station. */ bart?: string; /** See rail-stops.ts. */ oneWay?: Record<string, number>; rarely?: Record<string, number[]> }
export interface Network { routes: RailRoute[]; stops: Stop[]; labels: Label[] }
export interface BusRoute {
  line: string;
  name: string;
  paths: RailRoute["paths"];
  directions?: number[];
  stops?: (Label & { direction: number; variant?: boolean })[];
}
export interface BusNetwork { routes: BusRoute[] }
export interface Fix extends Pt {
  id: string;
  line: string;
  angle: number;
  time: number;
  destination?: string;
  direction?: number;
  service?: "Local" | "Limited" | "Express";
  mode?: "bus";
  /** Predictions as the planner takes them. */
  due?: (number | null)[];
  later?: { direction: number; destination?: string; due: (number | null)[] };
  previous?: Pt & { angle: number; time: number };
}

export const VEHICLE_DETAIL = 2.5;
export const isStreetRail = (mode: Mode | "bus") => mode === "f" || mode === "cable";
export const FULL_SPRITES = 6;

/** The scale the map opens at, whatever the shape of the screen. */
export const openingScale = (width: number, height: number) => height > width ? Math.max(width / SF.width, height / SF.height) : Math.min(width / 1440, height / 915);
/** Streetcars and cable cars come in here on a screen of this size, one zoom step in from the opening view and never after buses. */
export const streetRailFrom = (width: number, height: number) => Math.min(openingScale(width, height) * 1.25, VEHICLE_DETAIL);
export const BUS_ROUTES = 9;

/** Station names have first choice of space, then Metro stops, then local stops. */
export function nameScale(stop: Stop, modes: ReadonlyMap<string, Mode>) {
  const services = stop.lines.map((line) => modes.get(line));
  if (stop.major || services.includes("bart") || services.includes("train")) return 0;
  return services.includes("metro") ? 6 : 12;
}

export function opacity(age: number, line: string): number {
  return age < liveSeconds(line) ? 1 : age < 600 ? 0.45 : 0;
}

export const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));

/** Independent north-up camera. Fit always shows all the stops, even in portrait. */
export class SfCamera {
  scale = 1;
  ox = 0;
  oy = 0;
  width = 0;
  height = 0;
  private framing: "initial" | "fit" | null = "initial";

  // A trip or station sheet covers one side of the canvas. Constrain pan
  // and zoom to the part that's still visible, including at the city's edges.
  private left = 0;
  private bottom = 0;
  setInsets(left: number, bottom: number) {
    this.left = left;
    this.bottom = bottom;
  }
  /** Another part of the canvas is covered now. What was in the middle of the open part stays there. */
  makeRoom(left: number, bottom: number) {
    if (left === this.left && bottom === this.bottom) return;
    const centre = this.world(this.middle), framing = this.framing;
    this.setInsets(left, bottom);
    if (framing) this.fit(framing);
    else this.move(centre, this.middle, this.scale);
  }
  clearInsets() { this.makeRoom(0, 0); }

  get min() { return Math.min((this.width - this.left) / SF.width, (this.height - this.bottom) / SF.height); }
  get max() { return Math.max(64, this.min); }
  /** The size of the part that nothing covers. */
  get open() { return { width: this.width - this.left, height: this.height - this.bottom }; }
  get middle() { return { x: (this.width + this.left) / 2, y: (this.height - this.bottom) / 2 }; }

  private get opening() { return openingScale(this.width, this.height); }
  get streetRail() { return streetRailFrom(this.width, this.height); }

  screen(p: Pt) { return { x: p.x * this.scale + this.ox, y: p.y * this.scale + this.oy }; }
  world(p: Pt) { return { x: (p.x - this.ox) / this.scale, y: (p.y - this.oy) / this.scale }; }

  resize(width: number, height: number) {
    const centre = this.world(this.middle);
    this.setInsets(0, 0);
    this.width = width;
    this.height = height;
    if (this.framing) this.fit(this.framing);
    else this.move(centre, this.middle, this.scale);
  }

  fit(framing: "initial" | "fit" = "fit") {
    const portrait = this.height > this.width;
    const initial = framing === "initial";
    const scale = initial ? this.opening : this.min;
    this.move({ x: initial && portrait ? 865 : 750, y: 587 }, this.middle, scale);
    this.framing = framing;
  }

  /** Keep the same world point under the cursor, or between two moving fingers. */
  move(anchor: Pt, dest: Pt, scale: number) {
    this.framing = null;
    this.scale = clamp(scale, this.min, this.max);
    const offset = (view: number, image: number, value: number) => {
      const space = view - image * this.scale;
      return space >= 0 ? space / 2 : clamp(value, space, 0);
    };
    this.ox = this.left + offset(this.width - this.left, SF.width, dest.x - this.left - anchor.x * this.scale);
    const south = SF_SOUTH + (SF.height - SF_SOUTH) / Math.max(1, this.scale);
    this.oy = offset(this.height - this.bottom, south, dest.y - anchor.y * this.scale);
  }

  zoom(factor: number, at = this.middle) { this.move(this.world(at), at, this.scale * factor); }
  pan(x: number, y: number) { this.move(this.world({ x: 0, y: 0 }), { x, y }, this.scale); }
}
