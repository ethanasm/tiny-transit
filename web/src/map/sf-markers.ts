// At city scale a train may not have room for its badge, but leaving it out
// makes the service look worse than it is. Every vehicle gets a marker: the
// badge with its line's name, or a small one with an arrow.
//
// The layout is worked out on every frame, and trains creep along by a pixel
// or two a second, so two of them can sit right at the limit of what fits for
// a long time. Two things keep that calm. A vehicle holds on to the marker it
// has until something really covers it, and needs room to spare for a bigger
// one (Hold). What is drawn then eases to each new size and place (MarkerMotion).
import { type Box, overlap } from "./sf-draw";
import type { Pt } from "./view";

export type Tier = "badge" | "small";
/** The marker a vehicle has now: its size, and how far it stands off its position. */
export type Hold = {
  tier: Tier;
  dx: number;
  dy: number;
  /** There has been room for a bigger marker for a while, so it may take it. */
  ready: boolean;
};
export type Marker = {
  p: Pt; // the vehicle's true position on screen
  angle: number; // radians clockwise from up
  bus: boolean;
  box: Box; // the badge and its nose, on screen
  small: readonly [w: number, h: number]; // the small marker
  /** Lower numbers claim space first. */
  priority?: number;
  /** Unset for a vehicle that has just come on screen. */
  held?: Hold;
};
export type Placement = {
  tier: Tier;
  p: Pt;
  box: Box;
  /** The other vehicles leave room for a bigger marker than this. */
  wants?: boolean;
};

const RINGS = [10, 14, 18, 23, 28];
const APART = 12;
const CLEAR = 4;
/** Extra room, in px, that a vehicle needs before it changes to a better marker or place. */
const SPARE = 3;

const dotBox = ({ x, y }: Pt, [w, h]: Marker["small"]): Box => ({ x: x - w / 2, y: y - h / 2, w, h });
export const touches = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** A box with `by` px more on every side. */
export const grow = ({ x, y, w, h }: Box, by: number): Box => ({ x: x - by, y: y - by, w: w + 2 * by, h: h + 2 * by });

/** Small markers (dots, for short) for the items that have no badge. Each stays where it is while that
 * spot is clear. One that has to move goes beside its position, starting on
 * the right of the heading so opposing trains part to their own sides. */
export function placeDots(items: Pick<Marker, "p" | "angle" | "held" | "small">[], view: { w: number; h: number },
                          taken: Box[], open: (box: Box) => boolean): Placement[] {
  const dots: Pt[] = [];
  /** `spare` is the room needed on top of a bare fit. */
  const free = (at: Pt, small: Marker["small"], spare: number) =>
    dots.every(d => Math.hypot(d.x - at.x, d.y - at.y) >= APART + spare) && clear(dotBox(at, small), spare);
  /** Whether only other dots could be in the way. */
  const clear = (box: Box, spare = 0) => box.x >= 0 && box.y >= 0 && box.x + box.w <= view.w && box.y + box.h <= view.h &&
    !taken.some(b => touches(b, grow(box, spare))) && open(box);
  // Settle the ones that can stay first, so no other dot takes their spot.
  const staying = items.map(({ p, held, small }) => {
    // A follower's badge can stand much further off than a dot may.
    const at = held && (held.tier === "small" || !(held.dx || held.dy)) ? { x: p.x + held.dx, y: p.y + held.dy } : undefined;
    if (!at || !free(at, small, -SPARE / 2)) return;
    dots.push(at);
    return at;
  });
  // Then let those that stand aside go back to their position, if none of the
  // others is near it.
  items.forEach(({ p, held, small }, i) => {
    const at = staying[i];
    if (!at || !(held!.dx || held!.dy)) return;
    const own = dots.indexOf(at);
    dots.splice(own, 1);
    if (free(p, small, SPARE)) staying[i] = p;
    dots.splice(own, 0, staying[i]!);
  });
  return items.map(({ p, angle, held, small }, i) => {
    let at = staying[i];
    if (!at) {
      at = p;
      if (!free(p, small, 0)) {
        let least = Infinity;
        search: for (const r of RINGS) {
          for (let i = 0; i < 8; i++) {
            const a = angle + i * Math.PI / 4;
            const dx = r * Math.cos(a), dy = r * Math.sin(a);
            // One that is already beside its position moves on to the next
            // spot along, not across to the other side.
            const cost = held ? r + Math.hypot(dx - held.dx, dy - held.dy) : r;
            const q = { x: p.x + dx, y: p.y + dy };
            if (cost >= least || !free(q, small, 0)) continue;
            at = q;
            least = cost;
            if (!held) break search;
          }
        }
        // No spot is clear. Stay where it is, or start where the others leave the most of it to see.
        if (least === Infinity) {
          const stay = held?.tier === "small" ? { x: p.x + held.dx, y: p.y + held.dy } : p;
          if (stay !== p && clear(dotBox(stay, small))) at = stay;
          else {
            const room = (q: Pt) => Math.min(...dots.map(d => Math.hypot(d.x - q.x, d.y - q.y)));
            let most = room(p);
            for (const r of RINGS) for (let i = 0; i < 8; i++) {
              const a = angle + i * Math.PI / 4, q = { x: p.x + r * Math.cos(a), y: p.y + r * Math.sin(a) };
              if (room(q) <= most || !clear(dotBox(q, small))) continue;
              most = room(q);
              at = q;
            }
          }
        }
      }
      dots.push(at);
    }
    return { tier: "small", p: at, box: dotBox(at, small) };
  });
}

/** One placement per item, in the same order, and never fewer. Items come
 * in priority order. A badge never covers another vehicle's position. */
export function placeMarkers(items: Marker[], view: { w: number; h: number }, blocked: Box[],
                             open: (box: Box) => boolean): Placement[] {
  const taken: Box[] = [];
  const wants = new Set<Marker>();
  // Among equals, the one with the bigger marker keeps it. This is only about
  // who claims space: the items keep their order, so they are always painted
  // in the same one.
  const turns = [...items.keys()].sort((a, b) => (items[a]!.priority ?? 0) - (items[b]!.priority ?? 0) ||
    Number(items[a]!.held?.tier !== "badge") - Number(items[b]!.held?.tier !== "badge") || a - b);
  const badge = (item: Marker): Placement | undefined => {
    const { held, box } = item;
    if (box.x < 0 || box.y < 0 || box.x + box.w > view.w || box.y + box.h > view.h) return;
    const keeps = held?.tier === "badge", gains = !!held && !keeps;
    const covers = keeps ? touches : gains ? (a: Box, b: Box) => overlap(a, grow(b, SPARE)) : overlap;
    const clear = CLEAR + (keeps ? -SPARE / 2 : gains ? SPARE : 0);
    if (taken.some(b => covers(b, box))) return;
    // Rail comes first: a bus never costs a train its badge.
    if (items.some(o => o !== item && (item.bus || !o.bus) &&
      o.p.x > box.x - clear && o.p.x < box.x + box.w + clear &&
      o.p.y > box.y - clear && o.p.y < box.y + box.h + clear)) return;
    if (gains) {
      // Station names don't count here: they make way once it is ready.
      wants.add(item);
      if (!held.ready) return;
    }
    if (blocked.some(b => covers(b, box))) return;
    taken.push(box);
    return { tier: "badge", p: item.p, box, wants: wants.has(item) };
  };
  const badges: (Placement | undefined)[] = items.map(() => undefined);
  for (const i of turns) badges[i] = badge(items[i]!);
  const rest = items.filter((_, i) => !badges[i]);
  const dots = placeDots(rest, view, [...blocked, ...taken], open);
  let next = 0;
  return items.map((item, i) => badges[i] ?? { ...dots[next++]!, wants: wants.has(item) });
}

/** There must be room for a bigger marker for this long before a vehicle takes it. */
const DWELL_MS = 900;
/** Names are laid out again within this long, and make way for a marker that is ready. */
const NAMES_MS = 300;
/** A corrected position up to this many px away is slid to. A longer one is not: it would cross the map. */
const SLIDE = 40;

/** A critically damped spring: it sets off gently, never overshoots and is
 * there in about 0.4 s. A new goal on the way only bends its course. */
export function spring(from: { at: number; v: number }, goal: number, dt: number) {
  const pull = .012; // per ms
  const off = from.at - goal, push = (from.v + pull * off) * dt, fade = Math.exp(-pull * dt);
  return { at: goal + (off + push) * fade, v: (from.v - pull * push) * fade };
}
/** The time to move on by, `gap` ms after the last frame. Once all is still no
 * frames are drawn, so the first change after a rest starts from now instead
 * of being over at once. */
export const elapsed = (gap: number, moving: boolean) => Math.max(0, moving ? gap : Math.min(gap, 1000 / 30));
export type Eased = ReturnType<typeof spring>;
export const still = (at: number): Eased => ({ at, v: 0 });
export const settled = ({ at, v }: Eased, goal: number, within: number) => Math.abs(at - goal) < within && Math.abs(v) * 50 < within;

/** Whether the zoom went from `a` to `b` in one go, unlike in a pinch. */
export const jumped = (a: number, b: number) => a > 0 && Math.abs(Math.log(b / a)) > .2;

/** A badge shrinks to this scale as it turns into a small marker. */
export const DOT_SCALE = .5;
/** `grown` runs from 0, the small marker, to 1, the badge. */
const sizeOf = (grown: number, full: number) => DOT_SCALE + (full - DOT_SCALE) * grown;

type State = {
  tier: Tier;
  /** Where its marker belongs, off its position. */
  dx: number;
  dy: number;
  /** Where its marker is drawn, off its position, and how big. */
  x: Eased;
  y: Eased;
  grown: Eased;
  /** When there first was room for a bigger marker. */
  since?: number;
  /** Its position on the map, to notice a correction. */
  world: Pt;
};
export type Drawn = { x: number; y: number; size: number };

/** Remembers the marker each vehicle has from frame to frame. */
export class MarkerMotion {
  private states = new Map<string, State>();
  private last = 0;
  private scale = 0;
  private shown = "";
  private reduced = false;
  private moving = false;

  /** Forget every marker when something else is shown, or the zoom jumps. */
  show(what: string, scale: number, reduced: boolean) {
    if (what !== this.shown || jumped(this.scale, scale)) this.states.clear();
    this.shown = what;
    this.reduced = reduced;
  }

  /** What a vehicle holds, going into the layout at `ms`. */
  held(id: string, ms: number, scale: number): Hold | undefined {
    const s = this.states.get(id);
    // Zooming makes and takes room for everything at once, so don't wait then.
    // With reduced motion there may be no other frame until the next report.
    return s && { tier: s.tier, dx: s.dx, dy: s.dy,
      ready: this.reduced || scale !== this.scale || (s.since !== undefined && ms - s.since >= DWELL_MS) };
  }

  /** Take in the layout for `ms`, and say what to draw for each item. A
   * vehicle that was not there before starts out in its place. `full` is the
   * scale of its full badge. */
  step(items: { id: string; p: Pt; world: Pt; full: number; placed: Placement }[], ms: number, scale: number, reduced: boolean) {
    const dt = elapsed(ms - this.last, this.moving);
    const next = new Map<string, State>();
    let moving = false;
    const drawn = items.map(({ id, p, world, full, placed }): Drawn => {
      const dx = placed.p.x - p.x, dy = placed.p.y - p.y;
      const grown = Number(placed.tier === "badge");
      const was = this.states.get(id);
      const s: State = { tier: placed.tier, dx, dy, x: still(dx), y: still(dy), grown: still(grown), world };
      if (placed.wants) s.since = was?.since ?? ms;
      if (was && !reduced) {
        let { x, y } = was;
        const slip = { x: (was.world.x - world.x) * scale, y: (was.world.y - world.y) * scale };
        const far = Math.hypot(slip.x, slip.y);
        if (far > 3 && far <= SLIDE) {
          x = { ...x, at: x.at + slip.x };
          y = { ...y, at: y.at + slip.y };
        }
        const eased = { x: spring(x, dx, dt), y: spring(y, dy, dt), grown: spring(was.grown, grown, dt) };
        if (!settled(eased.x, dx, .2) || !settled(eased.y, dy, .2) || !settled(eased.grown, grown, .02)) {
          Object.assign(s, eased);
          moving = true;
        }
      }
      // Keep drawing until a vehicle waiting for more room has had its turn.
      if (s.since !== undefined && !reduced && ms - s.since < DWELL_MS + NAMES_MS) moving = true;
      next.set(id, s);
      return { x: p.x + s.x.at, y: p.y + s.y.at, size: sizeOf(s.grown.at, full) };
    });
    this.states = next;
    this.last = ms;
    this.scale = scale;
    this.moving = moving;
    return { drawn, moving };
  }
}
