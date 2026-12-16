import { project, type MapManifest, type Place } from "@tms/shared";
import stations from "../../../shared/data/market-stations.json" with { type: "json" };
import type { Camera, Pt } from "./view";
import type { SignBox } from "./market-streets";

const ids = new Set(stations.flatMap((s) => s.placeIds));
export const hasConcourse = (id: string) => ids.has(id);

/** Ground coordinates are shared with SpriteKit. Project once for this map. */
export function stationGeometry(manifest: MapManifest, places: Place[]) {
  const under = new Set(places.filter((p) => p.station && p.stops.some((s) => s.level !== "street")).map((p) => p.id));
  const point = ([lat, lon]: number[]) => project(manifest, { lat: lat!, lon: lon! });
  return stations.filter((station) => station.placeIds.some((id) => under.has(id))).map((station) => ({
    placeIds: station.placeIds,
    outline: station.outline.map(point),
    exits: station.exits.map((exit) => ({
      at: project(manifest, exit),
      landing: "landing" in exit && exit.landing ? point(exit.landing) : null,
      lift: "lift" in exit && !!exit.lift,
      ref: "ref" in exit ? exit.ref : undefined,
    })),
  }));
}

type Exit = ReturnType<typeof stationGeometry>[number]["exits"][number];

export class MarketStations {
  private readonly steps = new Path2D("M-6 5h4v-4h4v-4h4 M-5 0l5-5m-4 0h4v4");
  private readonly elevator = new Path2D("M-3 5V-5m-3 3 3-3 3 3M3-5V5m-3-3 3 3 3-3");
  private readonly halls = new Path2D();
  private readonly stairs = new Path2D();
  private readonly exits: Exit[] = [];

  constructor(manifest: MapManifest, places: Place[]) {
    for (const station of stationGeometry(manifest, places)) {
      station.outline.forEach(({ x, y }, i) => i ? this.halls.lineTo(x, y) : this.halls.moveTo(x, y));
      this.halls.closePath();
      for (const exit of station.exits) {
        this.exits.push(exit);
        if (exit.landing) {
          this.stairs.moveTo(exit.at.x, exit.at.y);
          this.stairs.lineTo(exit.landing.x, exit.landing.y);
        }
      }
    }
  }

  /** A translucent mezzanine beneath the tracks, with a two-tone casing
   * that remains legible on both the sunlit sidewalks and the night map. */
  drawHalls(ctx: CanvasRenderingContext2D, cam: Camera) {
    ctx.save();
    ctx.translate(cam.ox, cam.oy);
    ctx.scale(cam.scale, cam.scale);
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.fillStyle = "rgba(102,153,230,.56)";
    ctx.fill(this.halls);
    ctx.lineWidth = 4 / cam.scale;
    ctx.strokeStyle = "rgba(24,56,114,.88)";
    ctx.stroke(this.halls);
    ctx.lineWidth = 1.9 / cam.scale;
    ctx.strokeStyle = "#e8f5ff";
    ctx.stroke(this.halls);
    ctx.lineWidth = 3 / cam.scale;
    ctx.strokeStyle = "#f2f9ff";
    ctx.stroke(this.stairs);
    ctx.restore();
  }

  /** Keep the stair glyph precisely over the street entrance. Grow the
   * reference outward from the track so it never covers the trains. */
  drawExits(ctx: CanvasRenderingContext2D, cam: Camera, occupied?: SignBox[]) {
    const size = Math.min(1, cam.scale / 0.6);
    ctx.save();
    for (const exit of this.exits) {
      const p = cam.toScreen(exit.at);
      if (p.x < -42 || p.x > cam.width + 42 || p.y < -12 || p.y > cam.height + 12) continue;
      const ref = cam.scale >= 0.62 ? exit.ref : undefined;
      const side = ref?.startsWith("B") ? -1 : 1;
      const offset = ref ? side * 8.5 : 0;
      const half = ref ? 19 : 10.5 * size;
      occupied?.push({ x: p.x + offset, y: p.y, halfWidth: half, halfHeight: 10.5 * size });
      this.mark(ctx, p, size, offset, exit.lift, ref);
    }
    ctx.restore();
  }

  private mark(ctx: CanvasRenderingContext2D, p: Pt, size: number, offset: number, lift: boolean, ref?: string) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.scale(size, size);
    ctx.beginPath();
    const half = 10.5 + Math.abs(offset);
    ctx.roundRect(offset - half, -10.5, half * 2, 21, 6);
    ctx.shadowColor = "rgba(9,25,52,.4)";
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1;
    ctx.fillStyle = "#1352ac";
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.fillStyle = "#fff";
    if (ref) {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "700 10px -apple-system, system-ui, sans-serif";
      ctx.fillText(ref, offset * 2, 0.5);
    }
    if (size < 0.55) {
      ctx.beginPath();
      ctx.arc(0, 0, 4, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.lineJoin = ctx.lineCap = "round";
      ctx.lineWidth = 1.8;
      ctx.stroke(lift ? this.elevator : this.steps);
    }
    ctx.restore();
  }
}
