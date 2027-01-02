// Every underground station's hall and exits on All SF. tools/city/build-stations.ts places
// them in the city artwork, from the same coordinates as the Market Street map.
import stations from "../../../shared/data/city-stations.json" with { type: "json" };
import { StationLayer } from "./market-stations";
import type { Box } from "./sf-draw";
import type { CityView } from "./sf-tiles";

/** Below these zooms a station is a few pixels long, and its exits are on top of each other. */
export const HALLS = 4;
export const EXITS = 7;
const point = ([x, y]: number[]) => ({ x: x!, y: y! });

export class CityStations {
  // One map unit is about 11 m, so 11 here is as close in as 1 on Market Street. build-stations.ts sets when each reference shows.
  private readonly layer = new StationLayer(stations.map((s) => ({
    outline: s.outline.map(point),
    exits: s.exits.map((e) => ({
      at: { x: e.x, y: e.y },
      landing: "landing" in e && e.landing ? point(e.landing) : null,
      lift: "lift" in e && !!e.lift,
      ref: "ref" in e ? e.ref : undefined,
      side: "side" in e ? e.side : undefined,
      refFrom: "refFrom" in e ? e.refFrom : undefined,
    })),
  })), 12, Infinity);

  /** Under the tracks. */
  drawHalls(ctx: CanvasRenderingContext2D, cam: CityView) {
    if (cam.scale >= HALLS) this.layer.drawHalls(ctx, cam);
  }

  /** Under the names and vehicles, which keep clear of the boxes returned. */
  drawExits(ctx: CanvasRenderingContext2D, cam: CityView): Box[] {
    if (cam.scale < EXITS) return [];
    const signs: { x: number; y: number; halfWidth: number; halfHeight: number }[] = [];
    this.layer.drawExits(ctx, cam, signs);
    return signs.map((s) => ({ x: s.x - s.halfWidth, y: s.y - s.halfHeight, w: s.halfWidth * 2, h: s.halfHeight * 2 }));
  }
}
