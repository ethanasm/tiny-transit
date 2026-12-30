import { liveSeconds, type Vehicle } from "@tms/shared";

export type Freshness = "live" | "faded" | "estimated";

/** How a marker is drawn. serverNow is the server's clock, never the phone's (see data/clock.ts). */
export function freshness(v: Vehicle, serverNow: number): Freshness {
  if (v.source === "estimated") return "estimated";
  return serverNow - v.fixTime < liveSeconds(v.line) ? "live" : "faded";
}
