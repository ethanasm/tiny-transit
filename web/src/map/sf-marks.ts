// The outline of each service, and the markers and badges drawn in it. The page's badges (`badgeShape` in ui/format.ts)
// and the icons in public/sprites/*_icon.svg use the same outlines.
import type { Service } from "./sf-fleet";

/** Width and height of the color, without the white edge. */
export type Size = readonly [width: number, height: number];
type Ctx = CanvasRenderingContext2D;

/** The small marker, for a vehicle without room for its badge. */
export const SMALL: Record<Service, Size> = {
  metro: [12, 12], bart: [11.5, 11.5], train: [18, 11], f: [16.5, 16.5], cable: [14, 12], bus: [15, 11],
};
const SMALL_EDGE = 1.5;
/** The room a small marker takes, white edge included. */
export const smallBox = (mode: Service): Size => [SMALL[mode][0] + 2 * SMALL_EDGE, SMALL[mode][1] + 2 * SMALL_EDGE];
export const BADGE_EDGE = 2;
/** How far a badge's arrowhead reaches past its base, white edge included. */
export const NOSE = 8;

/** Metro is a circle, BART a square, Caltrain a pill, streetcars a diamond, cable cars a dome and buses a rectangle
 * with round corners. `by` grows it by that many px on every side, and `down` moves it. */
export function outline(ctx: Ctx, mode: Service, [width, height]: Size, by = 0, down = 0) {
  const w = width + 2 * by, h = height + 2 * by;
  ctx.beginPath();
  if (mode === "f") {
    // Its sides move out by that much too, so its points go further.
    const d = width / 2 + by * Math.SQRT2, r = .14 * height + by;
    ctx.moveTo(-d / 2, down - d / 2);
    ctx.arcTo(0, down - d, d / 2, down - d / 2, r);
    ctx.arcTo(d, down, d / 2, down + d / 2, r);
    ctx.arcTo(0, down + d, -d / 2, down + d / 2, r);
    ctx.arcTo(-d, down, -d / 2, down - d / 2, r);
    ctx.closePath();
    return;
  }
  const top = corner(mode, height) + by, foot = mode === "cable" ? .12 * height + by : top;
  ctx.roundRect(-w / 2, down - h / 2, w, h, [top, top, foot, foot]);
}
const corner = (mode: Service, height: number) =>
  height * ({ metro: .5, bart: .1, train: .5, f: .14, cable: .5, bus: .28 })[mode];

/** From the middle to the outline, `angle` radians clockwise from up. */
export function reach(mode: Service, [width, height]: Size, angle: number) {
  // A diamond is a square, turned.
  const [turn, half] = mode === "f" ? [Math.PI / 4, Math.SQRT1_2] : [0, 1];
  const x = Math.abs(Math.sin(angle + turn)), y = Math.abs(Math.cos(angle + turn));
  const r = mode === "cable" && Math.cos(angle) < 0 ? .12 * height : corner(mode, height);
  const w = width / 2 * half - r, h = height / 2 * half - r;
  // It leaves through a side, or through the round corner between them.
  const side = (w + r) / Math.max(x, 1e-6), end = (h + r) / Math.max(y, 1e-6);
  if (side * y <= h) return side;
  if (end * x <= w) return end;
  const along = w * x + h * y;
  return along + Math.sqrt(Math.max(0, along * along - w * w - h * h + r * r));
}

/** The color in a white edge, over a faint shadow. The shadow is a plain shape: a blurred one for every bus is slow. */
export function body(ctx: Ctx, mode: Service, size: Size, bg: string, edge: number) {
  outline(ctx, mode, size, edge + .75, .75);
  ctx.fillStyle = "rgba(6,14,32,.4)";
  ctx.fill();
  outline(ctx, mode, size, edge);
  ctx.fillStyle = "#fff";
  ctx.fill();
  outline(ctx, mode, size);
  ctx.fillStyle = bg;
  ctx.fill();
}

/** It stays upright, so that a square never looks like a diamond. Only the arrow in it turns. */
export function drawSmall(ctx: Ctx, mode: Service, bg: string, fg: string, angle: number) {
  body(ctx, mode, SMALL[mode], bg, SMALL_EDGE);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, -4);
  ctx.lineTo(3.2, 3.1);
  ctx.lineTo(0, 1.5);
  ctx.lineTo(-3.2, 3.1);
  ctx.closePath();
  ctx.fillStyle = fg;
  ctx.fill();
}

const bases = new Map<string, number>();
/** How far ahead of the middle the arrowhead's base is, so that neither end of it is under the badge. */
export function noseBase(mode: Service, size: Size, angle: number) {
  const degrees = Math.round(angle * 180 / Math.PI), key = `${mode} ${size} ${degrees}`;
  let base = bases.get(key);
  if (base === undefined) {
    const a = degrees * Math.PI / 180;
    base = reach(mode, size, a) + 4;
    const clear = (side: number) => {
      const turn = Math.atan2(side, base!);
      return Math.hypot(side, base!) >= reach(mode, size, a + turn) + BADGE_EDGE + 1;
    };
    while (!clear(-4) || !clear(4)) base += .25;
    bases.set(key, base);
  }
  return base;
}

/** The arrowhead just ahead of a badge. */
export function drawNose(ctx: Ctx, mode: Service, size: Size, bg: string, angle: number) {
  ctx.save();
  ctx.rotate(angle);
  const base = -noseBase(mode, size, angle);
  ctx.beginPath();
  ctx.moveTo(-4, base);
  ctx.lineTo(0, base - 5);
  ctx.lineTo(4, base);
  ctx.closePath();
  ctx.lineJoin = "round";
  for (const [color, width] of [["rgba(6,14,32,.4)", 6.5], ["#fff", 5], [bg, 1.6]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.restore();
}
