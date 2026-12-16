import { badge } from "../vehicles/layer";
import type { Sprites } from "../vehicles/sprites";
import { type Fix, clamp, SfCamera, VEHICLE_DETAIL, vehicleVisibility } from "./sf";
import { type Box, overlap } from "./sf-draw";
import { CityFleet, lineBadge, type LineLookup } from "./sf-fleet";
import type { Pt } from "./view";

type Target = Pt & { fix: Fix; dx: number; dy: number; width: number; length: number };

// Stable per-vehicle phase keeps repeat reports and camera changes from
// restarting every ring at the same instant.
function pulse(ctx: CanvasRenderingContext2D, id: string, ms: number, reduced: boolean, alpha: number) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  const phase = ((ms + (hash >>> 0)) % 2400) / 2400;
  ctx.globalAlpha = alpha * (reduced ? .65 : .9 * Math.min(phase / .2, (1 - phase) / .8));
  ctx.beginPath();
  ctx.arc(0, 0, reduced ? 11 : 7 + 10 * phase, 0, 2 * Math.PI);
  ctx.strokeStyle = "#132f45";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 1.6;
  ctx.stroke();
}

/** A transparent layer so moving trains never require redrawing or
 * night-grading thousands of buildings underneath them. */
export class CityVehicles {
  private hits: Target[] = [];
  private caltrain = new Image();
  private caltrainMid = new Image();

  constructor(private sprites: Sprites, redraw: () => void, private lineOf: LineLookup) {
    this.caltrain.onload = redraw;
    this.caltrain.src = import.meta.env.BASE_URL + "sprites/caltrain.svg";
    this.caltrainMid.onload = redraw;
    this.caltrainMid.src = import.meta.env.BASE_URL + "sprites/caltrain_mid.svg";
  }

  hit(cam: SfCamera, p: Pt) {
    if (!vehicleVisibility(cam.world(p), cam.scale)) return;
    let best: Fix | undefined;
    let distance = 10;
    // Resolve taps against the latest rendered positions, including
    // every carriage and the badges, starting with the topmost target.
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const t = this.hits[i]!;
      const x = p.x - t.x, y = p.y - t.y;
      const across = Math.abs(x * t.dy - y * t.dx) - t.width / 2;
      const along = Math.abs(x * t.dx + y * t.dy) - t.length / 2;
      const d = Math.hypot(Math.max(across, 0), Math.max(along, 0));
      if (d < distance) { distance = d; best = t.fix; }
    }
    return best;
  }

  // Reserve the space occupied by visible cars before laying out labels.
  // A few small boxes along a train fit diagonals better than one large box.
  reserved(cam: SfCamera, fleet: CityFleet, reduced: boolean, now: number) {
    const boxes: Box[] = [];
    for (const { cars, length } of fleet.frame(now, performance.now(), cam.scale, reduced)) {
      for (const car of cars) {
        if (!vehicleVisibility(car, cam.scale)) continue;
        const p = cam.screen(car);
        if (p.x < -length || p.y < -length || p.x > cam.width + length || p.y > cam.height + length) continue;
        const angle = car.angle * Math.PI / 180;
        const radius = Math.max(4, length / 8);
        for (let n = radius - length / 2; n < length / 2; n += 2 * radius) {
          boxes.push({ x: p.x + Math.sin(angle) * n - radius, y: p.y - Math.cos(angle) * n - radius,
            w: 2 * radius, h: 2 * radius });
        }
      }
    }
    return boxes;
  }

  draw(ctx: CanvasRenderingContext2D, cam: SfCamera, fleet: CityFleet, labels: Box[],
       now: number, ms: number, reduced: boolean, selected?: string) {
    this.hits = [];
    const signs: { target: Target; alpha: number; mark: ReturnType<typeof lineBadge> }[] = [];
    const occupied = labels.slice();
    const strength = clamp((VEHICLE_DETAIL - cam.scale) / .3, 0, 1);
    let moving = false, pulsing = false;
    for (const { fix, mode, cars, length, alpha, moving: inMotion } of fleet.frame(now, ms, cam.scale, reduced)) {
      const lead = cam.screen(cars[0]!);
      const reach = length * cars.length + 40;
      if (lead.x < -reach || lead.y < -reach || lead.x > cam.width + reach || lead.y > cam.height + reach) continue;
      moving ||= inMotion;
      const active = selected === fix.id;
      const sprite = mode === "metro" ? this.sprites.lrv : mode === "bus" ? this.sprites.bus :
        mode === "cable" ? this.sprites.cable : mode === "train" ? this.caltrain :
        mode === "bart" ? this.sprites.bart_lead : this.sprites.pcc;
      if (!sprite.naturalWidth) continue;
      const width = Math.max(cars.length > 1 ? 4 : 6, length * sprite.naturalWidth / sprite.naturalHeight);
      for (const [i, car] of cars.entries()) {
        const opacity = alpha * vehicleVisibility(car, cam.scale);
        if (!opacity) continue;
        const p = cam.screen(car);
        const angle = car.angle * Math.PI / 180;
        const dx = Math.sin(angle), dy = -Math.cos(angle);
        const target = { ...p, fix, dx, dy, width, length };
        this.hits.push(target);
        ctx.save();
        ctx.translate(p.x, p.y);
        if (!i && alpha === 1 && strength > 0 && p.x >= -17 && p.x <= cam.width + 17 &&
            p.y >= -17 && p.y <= cam.height + 17) {
          // Keep overlapping rings from obscuring the highlighted route downtown.
          const emphasis = selected && !active ? .35 : 1;
          pulse(ctx, fix.id, ms, reduced, strength * opacity * emphasis);
          pulsing ||= !reduced;
        }
        ctx.rotate(angle);
        ctx.globalAlpha = opacity;
        ctx.beginPath();
        ctx.roundRect(-width / 2 - 1, -length / 2 - 1, width + 2, length + 2, 3);
        if (active) {
          ctx.strokeStyle = "#ffca38";
          ctx.lineWidth = 7;
          ctx.stroke();
        }
        ctx.fillStyle = "#fff";
        ctx.strokeStyle = "#132f45";
        ctx.lineWidth = 1.25;
        ctx.fill();
        ctx.stroke();
        ctx.save();
        // Caltrain cab cars face outwards.
        const rearCab = mode === "train" && i === 6;
        const coach = mode === "train" ? this.caltrainMid : this.sprites.bart_mid;
        const image = i && !rearCab && coach.naturalWidth ? coach : sprite;
        if (mode !== "train" || rearCab) ctx.rotate(Math.PI);
        ctx.drawImage(image, -width / 2, -length / 2, width, length);
        ctx.restore();
        if (!i && cam.scale >= VEHICLE_DETAIL) {
          // The chevron and badge both travel ahead of the front car.
          ctx.beginPath();
          ctx.moveTo(-4, -length / 2 - 2);
          ctx.lineTo(0, -length / 2 - 8);
          ctx.lineTo(4, -length / 2 - 2);
          ctx.closePath();
          ctx.fillStyle = "#132f45";
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.fill();
          signs.push({ target, alpha: opacity, mark: lineBadge(fix.line, mode, this.lineOf) });
        }
        ctx.restore();
      }
    }
    // Preserve station names and avoid stacking several badges at a stop.
    // Rail gets first choice of space, then buses.
    signs.sort((a, b) => Number(!!a.target.fix.mode) - Number(!!b.target.fix.mode));
    for (const { target, alpha, mark } of signs) {
      const { x, y, dx, dy, length, fix } = target;
      const w = Math.max(20, mark.text.length * 9 + (mark.text.length > 1 ? 11 : 0));
      const distance = length / 2 + 19 + Math.abs(dx) * (w - 20) / 2;
      for (const side of [0, 1, -1]) {
        const away = side ? Math.max(18, w / 2 + target.width / 2 + 4) : 0;
        const ahead = side ? length / 2 : distance;
        const at = { x: x + dx * ahead + side * dy * away, y: y + dy * ahead - side * dx * away };
        const box = { x: at.x - w / 2, y: at.y - 10, w, h: 20 };
        if (box.x < 0 || box.y < 0 || box.x + w > cam.width || box.y + 20 > cam.height ||
            occupied.some((b) => overlap(box, b))) continue;
        // The northwest notch and straight south/east edges can clip
        // a sign even while the front car is still on the map.
        if (!vehicleVisibility(cam.world(box), cam.scale) ||
            !vehicleVisibility(cam.world({ x: box.x + w, y: box.y + box.h }), cam.scale)) continue;
        ctx.save();
        ctx.globalAlpha = alpha;
        badge(ctx, at, mark.text, mark.bg, mark.fg);
        ctx.restore();
        occupied.push(box);
        this.hits.push({ ...at, fix, dx: 0, dy: 1, width: w, length: 20 });
        break;
      }
    }
    return { moving, pulsing };
  }
}
