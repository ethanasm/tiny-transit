import type { Vehicle } from "@tms/shared";

export type Freshness = "live" | "faded" | "estimated";

/** A GPS fix counts as live while it is under this many seconds old. */
export const LIVE_SECONDS = 180;

/** How a marker is drawn. serverNow is the server's clock, never the phone's (see data/clock.ts). */
export function freshness(v: Vehicle, serverNow: number): Freshness {
  if (v.source === "estimated") return "estimated";
  return serverNow - v.fixTime < LIVE_SECONDS ? "live" : "faded";
}
