import { drawnArea, drawnDepth, nearestDrawn } from "./extent";
import type { Pt } from "./view";
import { LIVE_SECONDS } from "../vehicles/freshness";

// Keep every tile, stop and vehicle on the original projection. The camera
// fits a shorter frame, with a small fog margin below Bayshore.
export const SF_ART = { width: 1500, height: 1080 };
export const SF = { width: SF_ART.width, height: 1032 };
export const SF_SOUTH = 1016;
export const SF_DRAWN = drawnArea([
  { x0: 0, y0: 143, x1: 270, y1: SF_SOUTH },
  { x0: 270, y0: 116, x1: 415, y1: SF_SOUTH },
  { x0: 415, y0: 0, x1: SF.width, y1: SF_SOUTH },
], SF.width, SF.height);

export function vehicleVisibility(p: Pt, scale: number) {
  return clamp(drawnDepth(SF_DRAWN, p) / Math.min(18, 36 / scale), 0, 1);
}

export const modes = {
  metro: ["Muni Metro", "#007568", "#41e0bc"],
  cable: ["Cable car", "#85448b", "#eea1fa"],
  f: ["F streetcar", "#c67520", "#ffc26d"],
  bart: ["BART", "#0865b5", "#6ccaff"],
  train: ["Caltrain", "#d33332", "#ff8580"],
} as const;
export type Mode = keyof typeof modes;
export interface RailRoute {
  line: string;
  agency: "muni" | "bart" | "caltrain";
  mode: Mode;
  color: string;
  paths: [number, number][][];
}
export interface Label extends Pt { name: string }
export interface Stop extends Label { lines: string[]; major?: boolean }
export interface Network { routes: RailRoute[]; stops: Stop[]; labels: Label[] }
export interface BusNetwork { routes: { line: string; name: string; paths: RailRoute["paths"] }[] }
export interface Fix extends Pt {
  id: string;
  line: string;
  angle: number;
  time: number;
  destination?: string;
  mode?: "bus";
  previous?: Pt & { angle: number; time: number };
}

export const VEHICLE_DETAIL = 2.5;
export const FULL_SPRITES = 6;
export const BUS_ROUTES = 9;

/** Station names have first choice of space, then Metro stops, then local stops. */
export function nameScale(stop: Stop, modes: ReadonlyMap<string, Mode>) {
  const services = stop.lines.map((line) => modes.get(line));
  if (stop.major || services.includes("bart") || services.includes("train")) return 0;
  return services.includes("metro") ? 6 : 12;
}

export function opacity(age: number): number {
  return age < LIVE_SECONDS ? 1 : age < 600 ? 0.45 : 0;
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

  get min() { return Math.min(this.width / SF.width, this.height / SF.height); }
  get max() { return Math.max(64, this.min); }
  get middle() { return { x: this.width / 2, y: this.height / 2 }; }

  screen(p: Pt) { return { x: p.x * this.scale + this.ox, y: p.y * this.scale + this.oy }; }
  world(p: Pt) { return { x: (p.x - this.ox) / this.scale, y: (p.y - this.oy) / this.scale }; }

  resize(width: number, height: number) {
    const centre = this.world(this.middle);
    this.width = width;
    this.height = height;
    if (this.framing) this.fit(this.framing);
    else this.move(centre, this.middle, this.scale);
  }

  fit(framing: "initial" | "fit" = "fit") {
    const portrait = this.height > this.width;
    const fill = Math.max(this.width / SF.width, this.height / SF.height);
    const initial = framing === "initial";
    const scale = !initial ? this.min : portrait ? fill : Math.min(this.width / 1440, this.height / 915);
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
    this.ox = offset(this.width, SF.width, dest.x - anchor.x * this.scale);
    const south = SF_SOUTH + (SF.height - SF_SOUTH) / Math.max(1, this.scale);
    this.oy = offset(this.height, south, dest.y - anchor.y * this.scale);

    // At deep zoom the empty Marin corner could fill the whole view.
    const centre = this.world(this.middle);
    const inside = nearestDrawn(SF_DRAWN, centre);
    this.ox += (centre.x - inside.x) * this.scale;
    this.oy += (centre.y - inside.y) * this.scale;
  }

  zoom(factor: number, at = this.middle) { this.move(this.world(at), at, this.scale * factor); }
  pan(x: number, y: number) { this.move(this.world({ x: 0, y: 0 }), { x, y }, this.scale); }
}
