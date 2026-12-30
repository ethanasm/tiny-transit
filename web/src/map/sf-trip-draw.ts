import type { Leg, Place, Point } from "@tms/shared/city-planner";
import type { Fix, SfCamera } from "./sf";

type MapRect = Pick<DOMRect, "left" | "top" | "width" | "height">;
type PanelRect = Pick<DOMRect, "left" | "top" | "width" | "right">;

/** Keep the camera's zoom anchor and pan bounds inside the uncovered map. */
export function insetForSheet(cam: SfCamera, map: MapRect, panel: PanelRect) {
  const docked = panel.left - map.left < 24 && panel.width < map.width * .65;
  const left = docked ? panel.right - map.left : 0;
  const bottom = docked ? map.height : Math.max(1, panel.top - map.top);
  cam.setInsets(left, map.height - bottom);
  return { left, bottom };
}

export function fitTrip(cam: SfCamera, map: MapRect, panel: PanelRect,
  legs: Pick<Leg, "path" | "vehicleId">[], fixes: Fix[] = []) {
  const points = legs.flatMap(l => l.path);
  if (!points.length || !map.width || !map.height) return;
  for (const leg of legs) {
    const vehicle = leg.vehicleId && fixes.find(v => v.id === leg.vehicleId);
    if (vehicle) points.push(vehicle);
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  const { left, bottom } = insetForSheet(cam, map, panel);
  const scale = Math.min(12, Math.max(60, map.width - left - 145) / Math.max(1, x1 - x0),
    Math.max(32, bottom - 100) / Math.max(1, y1 - y0));
  cam.move({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, cam.middle, scale);
}

/** A part of the trip on the map. An `approach` is the line from the rider's train to where they board it. */
export type MapLeg = Leg & { approach?: true };

/** The art layer is unchanged. Use the stop layer to show only the route's relevant stops. */
export function drawTrip(ctx: CanvasRenderingContext2D, cam: SfCamera, legs: MapLeg[], color: (ride: Leg) => string, me?: Place) {
  ctx.save();
  ctx.lineJoin = ctx.lineCap = "round";
  function dot(point: Point, fill: string, radius: number, rim = "#fff") {
    const {x, y} = cam.screen(point);
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = rim;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  if (legs.length) {
    ctx.fillStyle = "#1025424a";
    ctx.fillRect(0, 0, cam.width, cam.height);
    for (const leg of legs) {
      const walk = leg.kind === "walk";
      ctx.beginPath();
      for (const p of leg.path) {
        const {x, y} = cam.screen(p);
        ctx.lineTo(x, y);
      }
      ctx.strokeStyle = "#0b233f";
      ctx.lineWidth = walk ? 7 : 11;
      ctx.stroke();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = walk ? 4 : 8;
      if (walk) ctx.setLineDash([.5, 7]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (!walk) {
        ctx.strokeStyle = color(leg);
        ctx.lineWidth = 5;
        ctx.stroke();
      }
    }
    const labels: {x: number; y: number; width: number}[] = [];
    const named = new Set<string>();
    ctx.font = "bold 13px system-ui,sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    function label(point: Point, name: string) {
      const p = cam.screen(point);
      dot(point, "#fff", 6, "#246ac5");
      if (named.has(name)) return;
      if (p.x < 0 || p.x > cam.width || p.y < 0 || p.y > cam.height) return;
      const width = Math.min(184, ctx.measureText(name).width + 20);
      const x = Math.max(width / 2 + 6, Math.min(cam.width - width / 2 - 6, p.x));
      for (const y of [p.y + 32, p.y - 32, p.y + 62, p.y - 62]) {
        if (y < 14 || y > cam.height - 14 || labels.some(l => Math.abs(l.y - y) < 29 && Math.abs(l.x - x) < (l.width + width) / 2 + 4)) continue;
        labels.push({x, y, width});
        named.add(name);
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.roundRect(x - width / 2, y - 13, width, 26, 13);
        ctx.fill();
        ctx.fillStyle = "#11253c";
        ctx.fillText(name, x, y, width - 16);
        break;
      }
    }
    for (const leg of legs) {
      if (leg.kind !== "ride" || !leg.path.length) continue;
      if (!leg.approach) label(leg.path[0]!, leg.from);
      label(leg.path.at(-1)!, leg.to);
    }
    const start = legs.find(l => !l.approach)?.path[0], end = legs.at(-1)!.path.at(-1);
    if (start) dot(start, "#217aff", 7);
    if (end) dot(end, "#d93950", 9);
  }
  if (me) {
    dot(me, "#217aff44", 20, "#6eb2ff77");
    dot(me, "#217aff", 8);
  }
  ctx.restore();
}
