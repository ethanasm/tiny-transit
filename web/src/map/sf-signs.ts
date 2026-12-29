// The route badges beside full-size vehicles at street zoom. Each has a few
// places it could go around its vehicle. It keeps the one it has until
// something is in the way, slides to a new one nearby, and fades in and out.
import { type Box, overlap } from "./sf-draw";
import { type Eased, elapsed, grow, jumped, settled, spring, still, touches } from "./sf-markers";
import type { Pt } from "./view";

export interface Spot {
  id: string;
  /** Which car and which side of it: the same place from one frame to the next. */
  key: string;
  at: Pt;
  box: Box;
  /** The front of the vehicle, which the badge moves along with. */
  head: Pt;
  /** Rail comes first: a bus never costs a train its badge. */
  bus?: boolean;
}

/** A badge that lost its place needs this many px to spare around a new one. */
const SPARE = 2;
/** It slides to a place this close, in px, and fades across to one further off. */
const SLIDE = 70;
const FADE_MS = 200;

type State<T> = { spot?: T; x: Eased; y: Eased; alpha: number; placed: boolean };
export type Sign<T> = { spot: T; at: Pt; alpha: number; placed: boolean };

export class SignMotion<T extends Spot = Spot> {
  private states = new Map<string, State<T>>();
  private last = 0;
  private scale = 0;
  private moving = false;

  /** `spots` come best first for each vehicle. `heads` has every vehicle in
   * view, also one without a single spot. `occupied` gets the boxes taken. */
  step(spots: T[], heads: ReadonlyMap<string, Pt>, occupied: Box[], ms: number, scale: number, reduced: boolean) {
    if (jumped(this.scale, scale)) this.states.clear();
    const chosen = new Map<string, T>();
    const places = new Map<string, T[]>();
    for (const spot of spots) {
      const all = places.get(spot.id);
      if (all) all.push(spot);
      else places.set(spot.id, [spot]);
    }
    const take = (spot: T) => {
      chosen.set(spot.id, spot);
      occupied.push(spot.box);
    };
    for (const bus of [false, true]) {
      for (const spot of spots) {
        if (!!spot.bus !== bus) continue;
        const was = this.states.get(spot.id);
        if (was?.placed && was.spot?.key === spot.key && !occupied.some(b => touches(b, spot.box))) take(spot);
      }
      for (const [id, all] of places) {
        if (!!all[0]!.bus !== bus || chosen.has(id)) continue;
        const was = this.states.get(id);
        // Of the other places, a badge moves to the closest.
        const away = ({ at, head }: T) => Math.hypot(at.x - head.x - was!.x.at, at.y - head.y - was!.y.at);
        if (was?.placed) all.sort((a, b) => away(a) - away(b));
        const spare = was?.placed === false && scale === this.scale ? SPARE : 0;
        const spot = all.find(({ box }) => !occupied.some(b => overlap(grow(box, spare), b)));
        if (spot) take(spot);
      }
    }

    const dt = elapsed(ms - this.last, this.moving);
    const step = reduced ? 1 : dt / FADE_MS;
    const next = new Map<string, State<T>>();
    let moving = false;
    const opening = !this.states.size;
    const signs: Sign<T>[] = [];
    for (const [id, head] of heads) {
      const was = this.states.get(id);
      const spot = chosen.get(id);
      if (!spot) {
        // Remember that it has none, and fade out the badge it had.
        const alpha = Math.max(0, (was?.alpha ?? 0) - step);
        next.set(id, { spot: was?.spot, x: was?.x ?? still(0), y: was?.y ?? still(0), alpha, placed: false });
        if (!alpha || !was?.spot) continue;
        moving = true;
        signs.push({ spot: was.spot, at: { x: head.x + was.x.at, y: head.y + was.y.at }, alpha, placed: false });
        continue;
      }
      const x = spot.at.x - head.x, y = spot.at.y - head.y;
      const s: State<T> = { spot, x: still(x), y: still(y), alpha: 1, placed: true };
      if (was) {
        const far = Math.hypot(x - was.x.at, y - was.y.at) > SLIDE;
        s.alpha = Math.min(1, (far ? 0 : was.alpha) + step);
        // The gap grows with the zoom, and has to keep up with it.
        if (was.alpha && !far && !reduced && (was.spot?.key !== spot.key || scale === this.scale)) {
          const eased = { x: spring(was.x, x, dt), y: spring(was.y, y, dt) };
          if (!settled(eased.x, x, .2) || !settled(eased.y, y, .2)) {
            Object.assign(s, eased);
            moving = true;
          }
        }
      } else if (!opening) s.alpha = Math.min(1, step);
      if (s.alpha < 1) moving = true;
      next.set(id, s);
      signs.push({ spot, at: { x: head.x + s.x.at, y: head.y + s.y.at }, alpha: s.alpha, placed: true });
    }
    this.states = next;
    this.last = ms;
    this.scale = scale;
    this.moving = moving;
    return { signs, moving };
  }
}
