import { badge } from "../vehicles/layer";
import type { Sprites } from "../vehicles/sprites";
import { type Fix, clamp, FULL_SPRITES, modes, SfCamera, VEHICLE_DETAIL, vehicleVisibility } from "./sf";
import { type Box, overlap } from "./sf-draw";
import { CityFleet, lineBadge, type LineLookup, type Service } from "./sf-fleet";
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

// Axis-aligned bounds of a rotated car, including its contrasting rim.
function overviewBox(p: Pt, dx: number, dy: number, width: number, length: number) {
  const w = Math.abs(dx) * length + Math.abs(dy) * width + 5.5;
  const h = Math.abs(dy) * length + Math.abs(dx) * width + 5.5;
  return { x: p.x - w / 2, y: p.y - h / 2, w, h };
}

function miniatureWidth(mode: Service, scale: number) {
  const regional = mode === "bart" || mode === "train";
  if (scale < VEHICLE_DETAIL) return mode === "cable" ? 12 : regional ? 9 : 10;
  if (regional) return clamp(1.6 * scale, 5, 7);
  return clamp(6 + 1.5 * scale, 8, 12) + (mode === "cable" ? 2 : 0);
}

// Below street scale, use the legend colors and a tapered nose. The
// two outlines keep these tiny marks legible on tracks and streets alike.
function miniature(ctx: CanvasRenderingContext2D, mode: Service, width: number, length: number, lead: boolean, medium: boolean) {
  const x = width / 2, y = length / 2;
  const nose = lead ? Math.min(y * .6, x * .9) : 0;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(0, -y);
  ctx.lineTo(x, -y + nose);
  if (mode === "f") {
    ctx.arc(0, y - x, x, 0, Math.PI);
  } else {
    ctx.lineTo(x, y);
    ctx.lineTo(-x, y);
  }
  ctx.lineTo(-x, -y + nose);
  ctx.closePath();
  // At city scale a train can match its track exactly. A white rim
  // and dark inner edge separate the two in either lighting mode.
  ctx.strokeStyle = medium ? "#112639" : "#fff";
  ctx.lineWidth = medium ? 3 : 5.5;
  ctx.stroke();
  ctx.strokeStyle = medium ? "#fff" : "#091324";
  ctx.lineWidth = medium ? 1.6 : 2.8;
  ctx.stroke();
  ctx.fillStyle = mode === "bus" ? "#546779" : modes[mode][1];
  ctx.fill();
  if (!lead) return;
  if (medium) {
    if (length < 18) return;
    // At medium zoom the direction arrow sits just outside the nose.
    // Leave the livery visible on both sides of the inset roof.
    ctx.fillStyle = "#132f45";
    ctx.fillRect(-x * .78, -y + nose, width * .78, 3);
    ctx.fillStyle = "#d9eff8";
    ctx.fillRect(-x * .65, -y + nose, width * .65, 1);
    ctx.beginPath();
    ctx.roundRect(-x * .6, -y + nose + 5, width * .6, length - nose - 9, 1.5);
    ctx.fill();
    return;
  }
  if (mode === "bart" || mode === "train") {
    ctx.fillStyle = "#fff";
    ctx.fillRect(-x, y * .15, width, 1.5);
  }
  // The white chevron shows heading even when the badge moves to the side.
  ctx.beginPath();
  ctx.moveTo(-x * .7, -y + nose + 2);
  ctx.lineTo(0, -y + 2);
  ctx.lineTo(x * .7, -y + nose + 2);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2.2;
  ctx.stroke();
}

function locator(ctx: CanvasRenderingContext2D, ms: number, length: number, small: boolean, alpha: number, animate: boolean) {
  const phase = animate ? ms % 2400 / 2400 : .35;
  ctx.globalAlpha = alpha * (1 - phase);
  ctx.strokeStyle = "#ffca38";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(0, 0, (small ? 9 : length / 2 + 5) + 15 * phase, 0, 2 * Math.PI);
  ctx.stroke();
  if (!small) return;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = "#ffca38";
  ctx.strokeStyle = "#132f45";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, 7, 0, 2 * Math.PI);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(0, 0, 2.5, 0, 2 * Math.PI);
  ctx.fill();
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
  reserved(cam: SfCamera, fleet: CityFleet, reduced: boolean, now: number, selected?: string) {
    const boxes: Box[] = [];
    let pin: Pt | undefined;
    for (const { cars, length, fix, mode, markerOnly } of fleet.frame(now, performance.now(), cam.scale, reduced, selected)) {
      if (fix.id === selected && vehicleVisibility(cars[0]!, cam.scale)) {
        pin = cam.screen(cars[0]!);
        // At Fit, leave room for the route code as well as the gold dot.
        const r = cam.scale < VEHICLE_DETAIL ? 30 : 9;
        boxes.push({ x: pin.x - r, y: pin.y - r, w: 2 * r, h: 2 * r });
      }
      if (markerOnly) continue;
      for (const car of cars) {
        if (!vehicleVisibility(car, cam.scale)) continue;
        const p = cam.screen(car);
        if (p.x < -length || p.y < -length || p.x > cam.width + length || p.y > cam.height + length) continue;
        const angle = car.angle * Math.PI / 180;
        if (cam.scale < VEHICLE_DETAIL) {
          boxes.push(overviewBox(p, Math.sin(angle), -Math.cos(angle), miniatureWidth(mode, cam.scale), length));
          continue;
        }
        const radius = Math.max(4, length / 8);
        for (let n = radius - length / 2; n < length / 2; n += 2 * radius) {
          boxes.push({ x: p.x + Math.sin(angle) * n - radius, y: p.y - Math.cos(angle) * n - radius,
            w: 2 * radius, h: 2 * radius });
        }
      }
    }
    return { boxes, pin };
  }

  draw(ctx: CanvasRenderingContext2D, cam: SfCamera, fleet: CityFleet, labels: Box[],
       now: number, ms: number, reduced: boolean, selected?: string) {
    this.hits = [];
    const signs: { target: Target; alpha: number; mark: ReturnType<typeof lineBadge> }[] = [];
    const occupied = labels.slice();
    const overview = cam.scale < VEHICLE_DETAIL;
    const strength = clamp((VEHICLE_DETAIL - cam.scale) / .3, 0, 1);
    const small = cam.scale < FULL_SPRITES;
    let marker: { point: Pt; length: number; alpha: number; fix: Fix; animate: boolean } | undefined;
    let moving = false, pulsing = false;
    for (const { fix, mode, cars, length, alpha, moving: inMotion, markerOnly } of fleet.frame(now, ms, cam.scale, reduced, selected)) {
      const lead = cam.screen(cars[0]!);
      const reach = length * cars.length + 40;
      if (lead.x < -reach || lead.y < -reach || lead.x > cam.width + reach || lead.y > cam.height + reach) continue;
      moving ||= inMotion;
      const active = selected === fix.id;
      if (active && lead.x >= -25 && lead.y >= -25 && lead.x <= cam.width + 25 && lead.y <= cam.height + 25) {
        const opacity = alpha * vehicleVisibility(cars[0]!, cam.scale);
        if (opacity) {
          marker = { point: lead, length, alpha: opacity, fix, animate: alpha === 1 && !reduced };
          if (markerOnly) {
            // A followed bus retains its badge when it becomes a gold dot.
            const angle = cars[0]!.angle * Math.PI / 180;
            const target = { ...lead, fix, dx: Math.sin(angle), dy: -Math.cos(angle), width: 16, length: 16 };
            signs.push({ target, alpha: opacity, mark: lineBadge(fix.line, mode, this.lineOf) });
          }
          occupied.push({ x: lead.x - 9, y: lead.y - 9, w: 18, h: 18 });
        }
      }
      if (markerOnly) continue;
      const sprite = mode === "metro" ? this.sprites.lrv : mode === "bus" ? this.sprites.bus :
        mode === "cable" ? this.sprites.cable : mode === "train" ? this.caltrain :
        mode === "bart" ? this.sprites.bart_lead : this.sprites.pcc;
      if (!small && !sprite.naturalWidth) continue;
      const width = small ? miniatureWidth(mode, cam.scale) :
        Math.max(cars.length > 1 ? 4 : 6, length * sprite.naturalWidth / sprite.naturalHeight);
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
        if (!active && !i && alpha === 1 && strength > 0 && p.x >= -17 && p.x <= cam.width + 17 &&
            p.y >= -17 && p.y <= cam.height + 17) {
          // Keep overlapping rings from obscuring the highlighted route downtown.
          const emphasis = selected ? .35 : 1;
          pulse(ctx, fix.id, ms, reduced, strength * opacity * emphasis);
          pulsing ||= !reduced;
        }
        ctx.rotate(angle);
        ctx.globalAlpha = opacity;
        if (small) {
          miniature(ctx, mode, width, length, i === 0, cam.scale >= VEHICLE_DETAIL);
        } else {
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
        }
        if (!i) signs.push({ target, alpha: opacity, mark: lineBadge(fix.line, mode, this.lineOf) });
        if (!i && !overview) {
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
        }
        ctx.restore();
      }
    }
    // Preserve station names and avoid stacking several badges at a stop.
    // The selected vehicle gets first choice of space, then rail, then buses.
    const priority = (fix: Fix) => fix.id === selected ? -1 : Number(!!fix.mode);
    signs.sort((a, b) => priority(a.target.fix) - priority(b.target.fix));
    const scale = overview ? .85 : 1;
    const h = 20 * scale;
    // At Fit a badge can be as big as a train. Keep adjacent cars visible.
    const bodies = overview ? this.hits.map((t) => ({
      ...overviewBox(t, t.dx, t.dy, t.width, t.length), fix: t.fix,
    })) : [];
    for (const { target, alpha, mark } of signs) {
      const { x, y, dx, dy, length, fix } = target;
      const w = scale * Math.max(20, mark.text.length * 9 + (mark.text.length > 1 ? 11 : 0));
      const gap = overview ? (fix.id === selected ? 7 : 3) : 9;
      const distance = length / 2 + gap + h / 2 + Math.abs(dx) * (w - h) / 2;
      // At the map edge a forward badge may be clipped. A position
      // directly beside the car still leaves the nose visible.
      const away = Math.max(18, w / 2 + target.width / 2 + 4);
      const shoulder = length / 2;
      const offsets = [[distance, 0], [shoulder, away], [shoulder, -away]] as [number, number][];
      if (overview) offsets.push([-shoulder, away], [-shoulder, -away], [-distance, 0]);
      const options = offsets.map(([ahead, side]) =>
        ({ x: x + dx * ahead + dy * side, y: y + dy * ahead - dx * side }));
      if (overview && fix.id === selected) {
        // A diagonal bearing can leave all six positions inside the pin's
        // exclusion box. The dot itself has no preferred orientation.
        options.push({ x, y: y - 14 - h / 2 }, { x, y: y + 14 + h / 2 },
          { x: x + 14 + w / 2, y }, { x: x - 14 - w / 2, y });
      }
      for (const at of options) {
        const box = { x: at.x - w / 2, y: at.y - h / 2, w, h };
        if (box.x < 0 || box.y < 0 || box.x + w > cam.width || box.y + h > cam.height ||
            occupied.some((b) => overlap(box, b))) continue;
        if (bodies.some((car) => car.fix !== fix && overlap(box, car))) continue;
        // The front car can be on the map while the sign is in the fog.
        if (!vehicleVisibility(cam.world(box), cam.scale) ||
            !vehicleVisibility(cam.world({ x: box.x + w, y: box.y + box.h }), cam.scale)) continue;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(at.x, at.y);
        ctx.scale(scale, scale);
        badge(ctx, { x: 0, y: 0 }, mark.text, mark.bg, mark.fg);
        ctx.restore();
        occupied.push(box);
        this.hits.push({ ...at, fix, dx: 0, dy: 1, width: w, length: h });
        break;
      }
    }
    // Above every sprite and badge, even if the selected vehicle shares a stop.
    if (marker) {
      const { point, length, alpha, fix, animate } = marker;
      ctx.save();
      ctx.translate(point.x, point.y);
      locator(ctx, ms, length, small, alpha, animate);
      ctx.restore();
      this.hits.push({ ...point, fix, dx: 0, dy: 1, width: 16, length: 16 });
      pulsing ||= animate;
    }
    return { moving, pulsing };
  }
}
