// At city scale a train may not have room for its badge, but leaving it out
// makes the service look worse than it is. Every vehicle gets a marker: the
// full badge, a smaller one, or a dot in the line's color.
import { type Box, overlap } from "./sf-draw";
import type { Pt } from "./view";

/** 0 is the full badge, 1 the mini badge and 2 a dot. */
export type Tier = 0 | 1 | 2;
export type Marker = {
  p: Pt; // the vehicle's true position on screen
  angle: number; // radians clockwise from up
  bus: boolean;
  boxes: [full: Box, mini: Box]; // the badge and its nose, on screen
};
export type Placement = { tier: Tier; p: Pt; box: Box };

export const MINI = .62;
export const DOT = 8;
const RINGS = [7, 11, 14, 18];
const APART = 7;
const CLEAR = 4;

const dotBox = ({ x, y }: Pt): Box => ({ x: x - DOT / 2, y: y - DOT / 2, w: DOT, h: DOT });
const touches = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** A dot beside its position if something is on it, starting on the right
 * of the heading so opposing trains part to their own sides of the track. */
export function placeDot({ p, angle }: Pick<Marker, "p" | "angle">, view: { w: number; h: number },
                         taken: Box[], dots: Pt[], open: (box: Box) => boolean): Placement {
  const free = (at: Pt) => {
    const box = dotBox(at);
    return box.x >= 0 && box.y >= 0 && box.x + box.w <= view.w && box.y + box.h <= view.h &&
      dots.every(d => Math.hypot(d.x - at.x, d.y - at.y) >= APART) && !taken.some(b => touches(b, box)) && open(box);
  };
  let at = p;
  search: if (!free(p)) {
    for (const r of RINGS) {
      for (let i = 0; i < 8; i++) {
        const a = angle + i * Math.PI / 4;
        const q = { x: p.x + r * Math.cos(a), y: p.y + r * Math.sin(a) };
        if (free(q)) { at = q; break search; }
      }
    }
  }
  dots.push(at);
  return { tier: 2, p: at, box: dotBox(at) };
}

/** One placement per item, in the same order, and never fewer. Items come
 * in priority order. A full badge never covers another vehicle's position,
 * and a mini badge moves at most one dot. */
export function placeMarkers(items: Marker[], view: { w: number; h: number }, blocked: Box[],
                             open: (box: Box) => boolean): Placement[] {
  const taken = blocked.slice();
  const beside = new Set<Marker>();
  const badges = items.map((item): Placement | undefined => {
    for (const tier of [0, 1] as const) {
      const box = item.boxes[tier];
      if (box.x < 0 || box.y < 0 || box.x + box.w > view.w || box.y + box.h > view.h) continue;
      if (taken.some(b => overlap(b, box))) continue;
      // Rail comes first: a bus never costs a train its badge.
      const under = items.filter(o => o !== item && (item.bus || !o.bus) &&
        o.p.x > box.x - CLEAR && o.p.x < box.x + box.w + CLEAR &&
        o.p.y > box.y - CLEAR && o.p.y < box.y + box.h + CLEAR);
      // Of two trains side by side, name one. The other's dot has room beside
      // the mini badge, but a queue would be pushed too far off its track.
      if (under.length > tier || under.some(o => beside.has(o))) continue;
      for (const o of under) beside.add(o);
      taken.push(box);
      return { tier, p: item.p, box };
    }
  });
  const dots: Pt[] = [];
  return items.map((item, i) => badges[i] ?? placeDot(item, view, taken, dots, open));
}
