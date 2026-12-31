import { iconURL, regional, type RegionalAgency } from "./agencies";
import type { Sprites } from "../vehicles/sprites";
import { type Fix, type Mode, clamp, FULL_SPRITES, SfCamera, vehicleVisibility } from "./sf";
import { type Box, overlap } from "./sf-draw";
import { DOT, DOT_SCALE, MINI, MarkerMotion, type Placement, grow, placeDots, placeMarkers, touches } from "./sf-markers";
import { SignMotion, type Spot } from "./sf-signs";
import { CityFleet, lineBadge, type LineLookup, type Service } from "./sf-fleet";
import { marketPoint, marketTaper } from "./sf-tracks";
import type { Pt } from "./view";

type Target = Pt & { fix: Fix; dx: number; dy: number; width: number; length: number };
type Shield = ReturnType<typeof lineBadge> & { width: number; radius: number };
type SignSpot = Spot & { fix: Fix; mark: Shield; opacity: number; tie?: Pt };
const ink = "#102039";
const height = 25;

// Upright shapes stay identifiable as the heading changes. A bus can have
// a long route code (e.g. NBUS), so only its width follows the text.
function shield(fix: Fix, mode: Service, lineOf: LineLookup): Shield {
  const mark = lineBadge(fix.line, mode, lineOf, fix.service);
  switch (mode) {
    case "metro": return { ...mark, width: 25, radius: 12.5 };
    case "bart": return { ...mark, width: 24, radius: 4 };
    case "train": return { ...mark, width: mark.text.length > 2 ? 40 : 34, radius: 12.5 };
    case "cable": return { ...mark, width: 30, radius: 5 };
    case "f": return { ...mark, width: 25, radius: 9 };
    case "bus": return { ...mark, width: Math.max(23, mark.text.length * 9 + 9) + (mark.operator ? 21 : 0), radius: 6 };
  }
}

function drawShield(ctx: CanvasRenderingContext2D, mark: Shield, icons: Record<RegionalAgency, HTMLImageElement>) {
  const { width, radius, bg, fg, text } = mark;
  ctx.beginPath();
  ctx.roundRect(-width / 2, -height / 2, width, height, radius);
  ctx.strokeStyle = ink;
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = fg;
  ctx.font = `800 ${text.length === 1 ? 16 : 12}px -apple-system,system-ui,"Helvetica Neue",sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (mark.operator) {
    const icon = icons[mark.operator];
    if (icon.naturalWidth) {
      ctx.drawImage(icon, 4 - width / 2, -9, 18, 18);
      ctx.fillText(text, 10.5, .5, width - 27);
    } else {
      ctx.fillText((mark.operator === "ggt" ? "GG " : "SM ") + text, 0, .5, width - 6);
    }
  } else ctx.fillText(text, 0, .5, width - 6);
}

function pointer(ctx: CanvasRenderingContext2D, tip: number) {
  ctx.beginPath();
  ctx.moveTo(-5, 8 - tip);
  ctx.lineTo(0, -tip);
  ctx.lineTo(5, 8 - tip);
  ctx.closePath();
  ctx.strokeStyle = ink;
  ctx.lineJoin = "round";
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.fill();
}

// The badge's color and outline, small enough for a crowded tunnel: how wide, how tall and how round.
const dots: Record<Service, [number, number, number]> = {
  metro: [DOT, DOT, DOT / 2], bart: [DOT, DOT, .8], train: [13, 7, 3.5], f: [DOT, DOT, 2.75], cable: [11, DOT, 2], bus: [11, DOT, 2.4],
};
/** Like the badge it stays upright, so that a square never looks like a diamond. Only the pointer goes round. */
function drawDot(ctx: CanvasRenderingContext2D, bg: string, angle: number, mode: Service) {
  const [width, tall, radius] = dots[mode];
  // From the middle to the edge that way.
  const r = Math.min(width / 2 / Math.max(1e-6, Math.abs(Math.sin(angle))), tall / 2 / Math.max(1e-6, Math.abs(Math.cos(angle))));
  const sin = Math.sin(angle), cos = Math.cos(angle);
  const at = (x: number, y: number) => [x * cos - y * sin, x * sin + y * cos] as const;
  ctx.beginPath();
  ctx.moveTo(...at(-2.75, .5 - r));
  ctx.lineTo(...at(0, -r - 4));
  ctx.lineTo(...at(2.75, .5 - r));
  ctx.closePath();
  ctx.roundRect(-width / 2, -tall / 2, width, tall, radius);
  ctx.lineJoin = "round";
  ctx.strokeStyle = ink;
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2.25;
  ctx.stroke();
  ctx.fillStyle = bg;
  ctx.fill();
}

// Stable per-vehicle phase keeps repeat reports and camera changes from
// restarting every ring at the same instant.
function pulse(ctx: CanvasRenderingContext2D, id: string, ms: number, reduced: boolean, selectedRadius?: number) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  const phase = reduced ? 0 : ((ms + (hash >>> 0)) % 2400) / 2400;
  const steady = selectedRadius ? .65 : .35;
  ctx.globalAlpha *= reduced ? steady : .9 * Math.min(phase / .2, (1 - phase) / .8);
  ctx.beginPath();
  ctx.arc(0, 0, selectedRadius ? selectedRadius + 15 * phase : 19 + 7 * phase, 0, 2 * Math.PI);
  ctx.strokeStyle = ink;
  ctx.lineWidth = selectedRadius ? 4.5 : 3;
  ctx.stroke();
  ctx.strokeStyle = selectedRadius ? "#ffca38" : "#fff";
  ctx.lineWidth = selectedRadius ? 3 : 1.6;
  ctx.stroke();
}

// Between the mini badge and the dot, the dot shows through the badge as it
// shrinks away, so one of the two is always solid.
const badgeAlpha = (size: number) => clamp((size - DOT_SCALE) / .12, 0, 1);
const dotAlpha = (size: number) => clamp((.54 - size) / .12, 0, 1);
/** Halfway, both are solid. From here down it is tapped as a dot, so there is
 * exactly one of the two targets at any moment. */
const tapsAsDot = (size: number) => size <= .42;

function centered(p: Pt, w: number, h: number): Box {
  return { x: p.x - w / 2, y: p.y - h / 2, w, h };
}

// Canvas bounds can extend into the fog, where hit testing is disabled.
function onMap(cam: SfCamera, box: Box) {
  return vehicleVisibility(cam.world(box), cam.scale) > 0 &&
    vehicleVisibility(cam.world({ x: box.x + box.w, y: box.y + box.h }), cam.scale) > 0;
}

// Opposing BART trains share the same route centerline. Offset each car
// to its right just enough to keep the two bodies apart at street zoom.
function carPoint(cam: SfCamera, car: Pt, angle: number, mode: Service, length: number, selected?: string, filter?: Mode) {
  const p = cam.screen(car);
  if (mode !== "bart" || selected) return p;
  // On Market, leave the shared centerline clear for Muni.
  const clearance = filter ? 0 : marketTaper(car, "bart") * Math.max(8, cam.scale * .25 + 2);
  const offset = length * .105 + 2 + clearance;
  return { x: p.x + Math.cos(angle) * offset, y: p.y + Math.sin(angle) * offset };
}

// A few small boxes along each car fit diagonal trains more tightly than
// one large rectangle when placing stop names and route badges.
function reserveCar(boxes: Box[], p: Pt, angle: number, length: number) {
  const radius = Math.max(4, length / 8);
  for (let n = radius - length / 2; n < length / 2; n += 2 * radius) {
    boxes.push(centered({ x: p.x + Math.sin(angle) * n, y: p.y - Math.cos(angle) * n }, 2 * radius, 2 * radius));
  }
}

/** A transparent layer so moving trains never require redrawing or
 * night-grading thousands of buildings underneath them. */
export class CityVehicles {
  filter?: Mode;
  private hits: Target[] = [];
  private labels: Box[] = [];
  private markers = new MarkerMotion();
  private signs = new SignMotion<SignSpot>();
  private caltrain = new Image();
  private caltrainMid = new Image();
  private regionalBuses = { ggt: new Image(), samtrans: new Image() };
  private icons = { ggt: new Image(), samtrans: new Image() };

  constructor(private sprites: Sprites, redraw: () => void, private lineOf: LineLookup) {
    for (const id of Object.keys(regional) as RegionalAgency[]) {
      this.regionalBuses[id].onload = this.icons[id].onload = redraw;
      this.regionalBuses[id].src = import.meta.env.BASE_URL + "sprites/" + regional[id].sprite + ".svg";
      this.icons[id].src = iconURL(id);
    }
    this.caltrain.onload = redraw;
    this.caltrain.src = import.meta.env.BASE_URL + "sprites/caltrain.svg";
    this.caltrainMid.onload = redraw;
    this.caltrainMid.src = import.meta.env.BASE_URL + "sprites/caltrain_mid.svg";
  }

  hit(cam: SfCamera, p: Pt, padding = 10) {
    if (!vehicleVisibility(cam.world(p), cam.scale)) return;
    // The generous hit padding must not steal taps on station names.
    if (this.labels.some((b) => p.x >= b.x && p.x < b.x + b.w && p.y >= b.y && p.y < b.y + b.h)) padding = 0;
    let best: Fix | undefined;
    let distance = padding;
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const t = this.hits[i]!;
      const x = p.x - t.x, y = p.y - t.y;
      const across = Math.abs(x * t.dy - y * t.dx) - t.width / 2;
      const along = Math.abs(x * t.dx + y * t.dy) - t.length / 2;
      const d = Math.hypot(Math.max(across, 0), Math.max(along, 0));
      if (d === 0) return t.fix;
      if (d < distance) { distance = d; best = t.fix; }
    }
    return best;
  }

  // The same layout supplies station exclusions and visible, tappable
  // markers. Reserve the heading tip as well as the two contrasting rims.
  // Every vehicle on screen gets a marker, however crowded the line is.
  private layout(cam: SfCamera, fleet: CityFleet, now: number, ms: number, reduced: boolean, selected?: string, labels: Box[] = []) {
    // Another line or selection is another map. Start it in its own layout.
    this.markers.show(`${selected ?? ""} ${this.filter ?? ""}`, cam.scale, reduced);
    const candidates = [];
    let moving = false;
    for (const { fix, mode, cars, alpha, moving: inMotion } of fleet.frame(now, ms, cam.scale, reduced, selected, this.filter)) {
      const car = cars[0]!;
      const active = selected === fix.id;
      const scale = selected ? (active ? 1.16 : .83) : .82 + .18 * clamp((cam.scale - .7) / .4, 0, 1);
      const p = cam.screen(selected || this.filter ? car : marketPoint(car, mode, cam.scale));
      // Keep the feed animating for a vehicle about to enter the view.
      if (p.x < -45 || p.y < -45 || p.x > cam.width + 45 || p.y > cam.height + 45) continue;
      moving ||= inMotion;
      const opacity = alpha * vehicleVisibility(car, cam.scale);
      if (!opacity || p.x < 0 || p.y < 0 || p.x > cam.width || p.y > cam.height) continue;
      const mark = shield(fix, mode, this.lineOf);
      const angle = car.angle * Math.PI / 180;
      const dx = Math.sin(angle), dy = -Math.cos(angle);
      // Project the rounded rectangle onto the heading so even the
      // corner of a wide bus badge cannot obscure the nose.
      const r = mark.radius;
      const tip = 12 + r + (mark.width / 2 - r) * Math.abs(dx) + (height / 2 - r) * Math.abs(dy);
      const box = (scale: number): Box => {
        const w = (mark.width + 6) * scale / 2, h = (height + 6) * scale / 2;
        const tx = dx * (tip + 2) * scale, ty = dy * (tip + 2) * scale;
        const x = Math.min(-w, tx), y = Math.min(-h, ty);
        return { x: p.x + x, y: p.y + y, w: Math.max(w, tx) - x, h: Math.max(h, ty) - y };
      };
      const bus = mode === "bus";
      const priority = active ? -1 : (bus ? 2 : 0) + (alpha < 1 ? 1 : 0);
      const boxes: [Box, Box] = [box(scale), box(MINI)];
      const held = this.markers.held(fix.id, ms, cam.scale);
      candidates.push({ p, world: { x: car.x, y: car.y }, scale, fix, angle, bus, mode, mark, tip, opacity, fresh: alpha === 1, boxes, priority, held });
    }
    // Keep the selected vehicle anchored. If followers are close together,
    // connect their badges back to the actual positions on the line.
    candidates.sort((a, b) => a.priority - b.priority);
    const view = { w: cam.width, h: cam.height };
    const open = (box: Box) => onMap(cam, box);
    let placed: Placement[];
    if (!selected) placed = placeMarkers(candidates, view, labels, open);
    else {
      const boxes: Box[] = [];
      const waiting = new Set<string>();
      const badges = candidates.map(({ boxes: [box], fix, p, held }): Placement | undefined => {
        const place = (dx: number, dy: number, at: Box): Placement => {
          boxes.push(at);
          return { tier: 0, p: { x: p.x + dx, y: p.y + dy }, box: at };
        };
        if (fix.id === selected) return place(0, 0, box);
        const inside = (at: Box) => at.x >= 0 && at.y >= 0 && at.x + at.w <= cam.width && at.y + at.h <= cam.height;
        if (held && held.tier < 2) {
          // Stay put until something is in the way. Go back to the line
          // only once there is room to spare.
          const { dx, dy } = held;
          const at = { ...box, x: box.x + dx, y: box.y + dy };
          if ((dx || dy) && !boxes.some(b => overlap(b, grow(box, 4)))) return place(0, 0, box);
          if (!boxes.some(b => touches(b, at)) && (!(dx || dy) || (inside(at) && onMap(cam, at)))) return place(dx, dy, at);
        }
        if (held?.tier === 2) {
          // Without a place it stays in line, instead of starting its wait over.
          waiting.add(fix.id);
          if (!held.ready) return;
        }
        if (!boxes.some(b => overlap(b, box))) return place(0, 0, box);
        for (let ring = 1; ring <= 3; ring++) {
          for (let i = 0; i < 8 * ring; i++) {
            const a = i * Math.PI / (4 * ring);
            const dx = Math.cos(a) * ring * (box.w + 10), dy = Math.sin(a) * ring * (box.h + 10);
            const at = { ...box, x: box.x + dx, y: box.y + dy };
            if (!inside(at) || boxes.some(b => overlap(b, at)) || !onMap(cam, at)) continue;
            return place(dx, dy, at);
          }
        }
      });
      const dots = placeDots(candidates.filter((_, i) => !badges[i]), view, boxes, open);
      let next = 0;
      placed = candidates.map((c, i) => badges[i] ?? { ...dots[next++]!, wants: waiting.has(c.fix.id) });
    }
    return { candidates, placed, moving };
  }

  /** The layout for this frame, eased from the one before. */
  private shields(cam: SfCamera, fleet: CityFleet, now: number, ms: number, reduced: boolean, selected?: string, labels: Box[] = []) {
    const { candidates, placed, moving } = this.layout(cam, fleet, now, ms, reduced, selected, labels);
    const { drawn, moving: settling } = this.markers.step(candidates.map((c, i) => (
      { id: c.fix.id, p: c.p, world: c.world, placed: placed[i]!, full: c.scale })), ms, cam.scale, reduced);
    const visible = candidates.map((c, i) => {
      const { x, y, size } = drawn[i]!;
      return { ...c, anchor: c.p, p: { x, y }, tier: placed[i]!.tier, full: c.scale, scale: size,
        width: (c.mark.width + 6) * size, length: (height + 6) * size };
    });
    return { visible, moving: moving || settling };
  }

  reserved(cam: SfCamera, fleet: CityFleet, reduced: boolean, now: number, selected?: string) {
    const ms = performance.now();
    if (cam.scale < FULL_SPRITES) {
      return this.layout(cam, fleet, now, ms, reduced, selected).placed.map(m => m.box);
    }
    const boxes: Box[] = [];
    for (const { cars, length, mode } of fleet.frame(now, ms, cam.scale, reduced, selected, this.filter)) {
      for (const car of cars) {
        if (!vehicleVisibility(car, cam.scale)) continue;
        const angle = car.angle * Math.PI / 180;
        const p = carPoint(cam, car, angle, mode, length, selected, this.filter);
        if (p.x < -length || p.y < -length || p.x > cam.width + length || p.y > cam.height + length) continue;
        reserveCar(boxes, p, angle, length);
      }
    }
    return boxes;
  }

  draw(ctx: CanvasRenderingContext2D, cam: SfCamera, fleet: CityFleet, labels: Box[],
       now: number, ms: number, reduced: boolean, selected?: string) {
    this.hits = [];
    this.labels = labels;
    let pulsing = false;
    if (cam.scale < FULL_SPRITES) {
      const { visible, moving } = this.shields(cam, fleet, now, ms, reduced, selected, labels);
      // Paint every pulse underneath the shields, including its neighbors.
      for (const { p, anchor, fix, fresh, opacity, tier, scale, full } of visible) {
        if (selected && tier < 2 && (p.x !== anchor.x || p.y !== anchor.y)) {
          ctx.beginPath();
          ctx.moveTo(anchor.x, anchor.y);
          ctx.lineTo(p.x, p.y);
          ctx.lineWidth = 3;
          ctx.strokeStyle = "#fff";
          ctx.stroke();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = ink;
          ctx.stroke();
        }
        // Rings mark the full badges. Around the small ones they'd be clutter.
        const ring = clamp((scale - MINI) / (full - MINI), 0, 1);
        if (!fresh || !ring || (selected && selected !== fix.id)) continue;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.globalAlpha = opacity * ring * (selected ? 1 : clamp((FULL_SPRITES - cam.scale) / .3, 0, 1));
        pulse(ctx, fix.id, ms, reduced, selected ? 21 : undefined);
        pulsing ||= !reduced;
        ctx.restore();
      }
      for (const { p, scale, fix, angle, tip, width, length, mark, opacity } of visible) {
        const badge = badgeAlpha(scale);
        if (!badge) continue;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.globalAlpha = opacity * badge;
        ctx.scale(scale, scale);
        ctx.save();
        ctx.rotate(angle);
        pointer(ctx, tip);
        ctx.restore();
        drawShield(ctx, mark, this.icons);
        ctx.restore();
        if (tapsAsDot(scale)) continue;
        this.hits.push({ ...p, fix, dx: 0, dy: 1, width, length },
          { x: p.x + Math.sin(angle) * (tip - 4) * scale, y: p.y - Math.cos(angle) * (tip - 4) * scale,
            fix, dx: 0, dy: 1, width: 10, length: 10 });
      }
      // Dots go on top, so a badge can never hide one. A target smaller than
      // the ink lets the nearest of two touching dots win the tap.
      for (const { p, scale, fix, angle, mode, mark, opacity } of visible) {
        const dot = dotAlpha(scale);
        if (!dot) continue;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.globalAlpha = opacity * dot;
        drawDot(ctx, mark.bg, angle, mode);
        ctx.restore();
        if (!tapsAsDot(scale)) continue;
        this.hits.push({ ...p, fix, dx: 0, dy: 1, width: 5, length: 5 });
      }
      return { moving, pulsing };
    }

    const signs: { target: Target; alpha: number; mark: Shield; bus: boolean; car: number; head: Pt }[] = [];
    const heads = new Map<string, Pt>();
    const occupied = labels.slice();
    let moving = false;
    for (const { fix, mode, cars, length, alpha, moving: inMotion } of fleet.frame(now, ms, cam.scale, reduced, selected, this.filter)) {
      const lead = cam.screen(cars[0]!);
      const reach = length * cars.length + 40;
      if (lead.x < -reach || lead.y < -reach || lead.x > cam.width + reach || lead.y > cam.height + reach) continue;
      moving ||= inMotion;
      heads.set(fix.id, lead);
      const active = selected === fix.id;
      const mark = shield(fix, mode, this.lineOf);
      const sprite = mark.operator ? this.regionalBuses[mark.operator] :
        mode === "metro" ? this.sprites.lrv : mode === "bus" ? this.sprites.bus :
        mode === "cable" ? this.sprites.cable : mode === "train" ? this.caltrain :
        mode === "bart" ? this.sprites.bart_lead : this.sprites.pcc;
      if (!sprite.naturalWidth) continue;
      const width = Math.max(cars.length > 1 ? 4 : 6, length * sprite.naturalWidth / sprite.naturalHeight);
      for (const [i, car] of cars.entries()) {
        const opacity = alpha * vehicleVisibility(car, cam.scale);
        if (!opacity) continue;
        const angle = car.angle * Math.PI / 180;
        const p = carPoint(cam, car, angle, mode, length, selected, this.filter);
        const target = { ...p, fix, dx: Math.sin(angle), dy: -Math.cos(angle), width, length };
        this.hits.push(target);
        reserveCar(occupied, p, angle, length);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(angle);
        ctx.globalAlpha = opacity;
        if (!i && active && alpha === 1) {
          pulse(ctx, fix.id, ms, reduced, length / 2 + 5);
          pulsing ||= !reduced;
          ctx.globalAlpha = opacity;
        }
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
        if (!i) pointer(ctx, length / 2 + 10);
        signs.push({ target, alpha: opacity, mark, bus: mode === "bus", car: i, head: lead });
        ctx.restore();
      }
    }
    signs.sort((a, b) => Number(!!a.target.fix.mode) - Number(!!b.target.fix.mode));
    const scale = .8;
    // Try the nose first, then the side of each visible car in order.
    // In a tight crop the head of a long train may be well off screen.
    const spots: SignSpot[] = [];
    for (const { target, alpha, mark, bus, car, head } of signs) {
      const { x, y, dx, dy, length, fix } = target;
      const w = (mark.width + 6) * scale, h = (height + 6) * scale;
      const distance = length / 2 + 12 + h / 2 + Math.abs(dx) * (w - h) / 2;
      // Clear the diagonals of the upright badge and the car's exclusion boxes.
      const away = Math.max(4, length / 8) * Math.SQRT2 + Math.hypot(w, h) / 2 + 7;
      const positions = [[0, -away], [0, away], [-length / 3, -away], [-length / 3, away]] as [number, number][];
      if (!car) positions.unshift([distance, 0]);
      for (const [i, [ahead, side]] of positions.entries()) {
        const anchor = { x: x + dx * ahead, y: y + dy * ahead };
        if (anchor.x < 0 || anchor.y < 0 || anchor.x > cam.width || anchor.y > cam.height) continue;
        const at = { x: anchor.x + dy * side, y: anchor.y - dx * side };
        const box = centered(at, w, h);
        if (box.x < 0 || box.y < 0 || box.x + w > cam.width || box.y + h > cam.height || !onMap(cam, box)) continue;
        // A line ties a badge at the side to the edge of its car.
        const edge = Math.sign(side) * (target.width / 2 + 1);
        const tie = side ? { x: anchor.x + dy * edge - head.x, y: anchor.y - dx * edge - head.y } : undefined;
        spots.push({ id: fix.id, key: `${car}:${i}`, at, box, head, tie, bus, fix, mark, opacity: alpha });
      }
    }
    const { signs: badges, moving: settling } = this.signs.step(spots, heads, occupied, ms, cam.scale, reduced);
    for (const { spot: { id, tie, mark, fix, box, opacity }, at, alpha, placed } of badges) {
      ctx.save();
      ctx.globalAlpha = opacity * alpha;
      if (tie) {
        const head = heads.get(id)!;
        ctx.beginPath();
        ctx.moveTo(head.x + tie.x, head.y + tie.y);
        ctx.lineTo(at.x, at.y);
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.strokeStyle = ink;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.translate(at.x, at.y);
      ctx.scale(scale, scale);
      drawShield(ctx, mark, this.icons);
      ctx.restore();
      if (placed) this.hits.push({ ...at, fix, dx: 0, dy: 1, width: box.w, length: box.h });
    }
    moving ||= settling;
    return { moving, pulsing };
  }
}
