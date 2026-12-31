import type { Leg, Place, Point } from "@tms/shared/city-planner";
import type { Fix, SfCamera } from "./sf";

/** Show all of a trip, and the vehicles on it, in the part of the map that is open (SfCamera.setInsets). */
export function fitTrip(cam: SfCamera, legs: Pick<Leg, "path" | "vehicleId">[], fixes: Fix[] = []) {
  const points = legs.flatMap(l => l.path);
  if (!points.length || !cam.width || !cam.height) return;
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
  const { width, height } = cam.open;
  const scale = Math.min(12, Math.max(60, width - 145) / Math.max(1, x1 - x0), Math.max(32, height - 120) / Math.max(1, y1 - y0));
  // The buttons over the map are at the top right, and the credit at the bottom left.
  cam.move({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, { x: cam.middle.x - 24, y: cam.middle.y - 6 }, scale);
}

/** A part of the trip on the map. An `approach` is the line from the rider's train to where they board it. */
export type MapLeg = Leg & { approach?: true };

function segHitsBox(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number) {
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-(bx - ax), ax - x0], [bx - ax, x1 - ax], [-(by - ay), ay - y0], [by - ay, y1 - ay]] as const) {
    if (Math.abs(p) < 1e-6) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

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
    const segments: [number, number, number, number][] = [];
    for (const leg of legs) {
      const walk = leg.kind === "walk";
      ctx.beginPath();
      for (let i = 0; i < leg.path.length; i++) {
        const {x, y} = cam.screen(leg.path[i]!);
        ctx.lineTo(x, y);
        if (i > 0) {
          const prev = cam.screen(leg.path[i - 1]!);
          segments.push([prev.x, prev.y, x, y]);
        }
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
    const stopDots: { point: Point; name: string }[] = [];
    for (const leg of legs) {
      if (leg.kind !== "ride" || !leg.path.length) continue;
      if (!leg.approach) stopDots.push({ point: leg.path[0]!, name: leg.from });
      stopDots.push({ point: leg.path.at(-1)!, name: leg.to });
    }
    const start = legs.find(l => !l.approach)?.path[0], end = legs.at(-1)!.path.at(-1);
    const obstacles: { x: number; y: number; r: number }[] = [
      ...stopDots.map(({ point }) => ({ ...cam.screen(point), r: 11 })),
      ...(start ? [{ ...cam.screen(start), r: 12 }] : []),
      ...(end ? [{ ...cam.screen(end), r: 14 }] : []),
      ...(me ? [{ ...cam.screen(me), r: 22 }] : []),
    ];
    const hitsDot = (x: number, y: number, width: number) => obstacles.some(d =>
      Math.hypot(Math.max(0, Math.abs(d.x - x) - width / 2), Math.max(0, Math.abs(d.y - y) - 13)) < d.r);
    const hitsPath = (x: number, y: number, width: number) => segments.some(([ax, ay, bx, by]) =>
      segHitsBox(ax, ay, bx, by, x - width / 2 - 2, y - 15, x + width / 2 + 2, y + 15));

    const labels: {x: number; y: number; width: number}[] = [];
    const named = new Set<string>();
    ctx.font = "bold 13px system-ui,sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    function label(point: Point, name: string) {
      const p = cam.screen(point);
      if (named.has(name)) return;
      if (p.x < 0 || p.x > cam.width || p.y < 0 || p.y > cam.height) return;
      const width = Math.min(184, ctx.measureText(name).width + 20);
      const { width: open, height: bottom } = cam.open, left = cam.width - open;
      const candidates: Point[] = [
        { x: p.x, y: p.y + 32 },
        { x: p.x, y: p.y - 32 },
        { x: p.x + width / 2 + 18, y: p.y },
        { x: p.x - width / 2 - 18, y: p.y },
        { x: p.x + width / 2 + 18, y: p.y - 24 },
        { x: p.x - width / 2 - 18, y: p.y - 24 },
        { x: p.x + width / 2 + 18, y: p.y + 24 },
        { x: p.x - width / 2 - 18, y: p.y + 24 },
        { x: p.x, y: p.y + 62 },
        { x: p.x, y: p.y - 62 },
      ];
      let chosen: Point | undefined, covering: Point | undefined;
      for (const cand of candidates) {
        const y = cand.y;
        // Beside the buttons at the top right.
        const x = Math.max(left + width / 2 + 6, Math.min(cam.width - width / 2 - (y < 140 ? 72 : 6), cand.x));
        // The credit is there.
        if (y > bottom - 62 && x - width / 2 < left + 275) continue;
        if (y < 14 || y > bottom - 14) continue;
        if (labels.some(l => Math.abs(l.y - y) < 29 && Math.abs(l.x - x) < (l.width + width) / 2 + 4)) continue;
        if (hitsDot(x, y, width)) {
          covering ??= { x, y };
          continue;
        }
        // Crossing the route beside the stop beats a clear spot further off.
        if (!hitsPath(x, y, width) && (Math.abs(y - p.y) < 40 || !chosen)) {
          chosen = { x, y };
          break;
        }
        chosen ??= { x, y };
      }
      // With no clear spot, a name over a dot still beats no name.
      chosen ??= covering;
      if (!chosen) return;
      const { x, y } = chosen;
      labels.push({x, y, width});
      named.add(name);
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.roundRect(x - width / 2, y - 13, width, 26, 13);
      ctx.fill();
      ctx.fillStyle = "#11253c";
      ctx.fillText(name, x, y, width - 16);
    }
    for (const s of stopDots) dot(s.point, "#fff", 6, "#246ac5");
    // The last stop's name gets the first pick of the space.
    for (const s of [...stopDots.slice(-1), ...stopDots.slice(0, -1)]) label(s.point, s.name);
    if (start) dot(start, "#217aff", 7);
    if (end) dot(end, "#d93950", 9);
  }
  if (me) {
    dot(me, "#217aff44", 20, "#6eb2ff77");
    dot(me, "#217aff", 8);
  }
  ctx.restore();
}
