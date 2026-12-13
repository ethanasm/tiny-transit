// Vehicles that share a track keep their order along it, a vehicle's length apart.
//
// Each frame the fleet hands over every vehicle that takes part (see Fleet.frame) as a Runner: its
// track, where it is along it and how long it is. plan() says which pairs share a track now, which
// of each pair leads, and an order to work the vehicles out in, leaders first. The fleet then holds
// each follower to no further on than its leaders' places this frame, less the gap: the follower's
// own motion slows and waits there (VehicleMotion.at's limit) and never steps back. settle() then
// looks for a follower held behind a leader that the feed has stuck behind it, and lets it by.
//
// Which of a pair leads is decided once, when they come to share a track, and kept while they do:
// the eye has seen that order, and only a pass could change it. It is decided by where they are
// drawn; a vehicle not yet drawn goes behind one that is unless it is far enough ahead to fit.
//
// Everything here is plain and ordered so it can be ported line for line: runners are taken in
// vehicle id order (ids are ASCII), and nothing depends on the order a Map is filled in.
import type { LineTrack } from "../vehicles/place";
import { type Run, type SharedTracks, mapAlong } from "./shared-track";

/** The follower's nose stays this many metres behind the leader's tail: "plus a little". */
export const GAP_MARGIN_METRES = 4;
/**
 * A follower held behind a leader for this long, while its own plan has it far enough past the
 * leader to fit there, goes past it: it fades out where it is held and in where its plan has it.
 * The leader is stuck (an old fix, a layover) or its order was wrong from the start. Muni fixes
 * come about every 90 s; a leader with a fresh fix moves on well before this.
 */
export const SWAP_SEC = 30;
/** Past the leader by this much more than the gap, so the leader does not run into it while it fades. */
const SWAP_SLACK_METRES = 20;
/** Two vehicles further apart along their shared track than their gap and this are not a pair yet. */
const REACH_METRES = 50;

export interface Runner {
  /** The vehicle's id: pairs and their order are kept by it. */
  id: string;
  agency: string;
  lt: LineTrack;
  /** Ground metres along lt where it is now: where it was last drawn, or where it will first be. */
  m: number;
  /** It has been drawn before. */
  shown: boolean;
  /** Metres from its lead point forward to its nose, and back to the rear of its last car. */
  nose: number;
  tail: number;
  /** Where it is on the ground, in metres east and north: only to rule out pairs far apart quickly. */
  e: number;
  n: number;
  /** Its motion: a pair's order is forgotten when either gets a new one (a new track, back after running out). */
  key: object;
  /** Its motion's count of fades and jumps: a pair's order is forgotten when either changes. */
  epoch: number;
  /** Fading across a correction or a jump: `m` is where it lands. It is not let past anyone, nor anyone past it. */
  landing: boolean;
}

/** One vehicle held behind another. Indices are into the runners given to plan(). */
export interface Link {
  lead: number;
  follow: number;
  /** Metres along the leader's track and the follower's that are the same place; null when they share one track. */
  xs: readonly number[] | null;
  ys: readonly number[] | null;
  /** Lead point to lead point, in metres: the leader's tail, the follower's nose and the margin. */
  gap: number;
}

/** Where `m` metres along the leader's track is along the follower's. */
export const toFollower = (k: Link, m: number) => (k.xs ? mapAlong(k.xs, k.ys!, m) : m);
/** Where `m` metres along the follower's track is along the leader's. */
export const toLeader = (k: Link, m: number) => (k.xs ? mapAlong(k.ys!, k.xs, m) : m);

interface Order {
  /** The id of the one in front. */
  lead: string;
  /** The two motions it was decided for, the lower id's first, and their counts of fades and jumps then. */
  a: object;
  b: object;
  ea: number;
  eb: number;
  /** When the follower's plan first had it far enough past the leader to fit, while held. */
  since?: number;
}

export interface Plan {
  links: Link[];
  /** Runner indices, every leader before its followers. */
  order: number[];
  /** Per runner, the indices of the links it follows by. */
  leaders: number[][];
}

export class Spacing {
  private orders = new Map<string, Order>();

  constructor(private readonly shared: SharedTracks) {}

  plan(runners: readonly Runner[]): Plan {
    const n = runners.length;
    // By id; then sweep eastward, so only pairs near each other are looked at. Straight-line
    // distance on the ground is never more than distance along a track.
    const byId = runners.map((_, i) => i).sort((i, j) => (runners[i]!.id < runners[j]!.id ? -1 : runners[i]!.id > runners[j]!.id ? 1 : 0));
    const rank = new Array<number>(n);
    byId.forEach((i, r) => (rank[i] = r));
    const byE = [...byId].sort((i, j) => runners[i]!.e - runners[j]!.e || rank[i]! - rank[j]!);
    let longest = 0;
    for (const r of runners) longest = Math.max(longest, r.nose + r.tail);
    const farthest = longest + GAP_MARGIN_METRES + REACH_METRES;
    const next = new Map<string, Order>();
    const links: Link[] = [];
    for (let u = 0; u < n; u++) {
      const p0 = byE[u]!;
      const P = runners[p0]!;
      for (let w = u + 1; w < n; w++) {
        const q0 = byE[w]!;
        const Q = runners[q0]!;
        if (Q.e - P.e > farthest) break;
        if (Math.hypot(Q.e - P.e, Q.n - P.n) > Math.max(P.tail + Q.nose, Q.tail + P.nose) + GAP_MARGIN_METRES + REACH_METRES) continue;
        // p before q by id.
        const [p, q] = rank[p0]! < rank[q0]! ? [p0, q0] : [q0, p0];
        const link = this.pair(runners, p, q, next);
        if (link) links.push(link);
      }
    }
    this.orders = next;
    // Leaders first (Kahn's algorithm, ready vehicles in id order). Any such order gives the same
    // result: a vehicle's place depends only on its own motion and its leaders' places.
    links.sort((x, y) => rank[x.follow]! - rank[y.follow]! || rank[x.lead]! - rank[y.lead]!);
    const leaders: number[][] = runners.map(() => []);
    const followers: number[][] = runners.map(() => []);
    links.forEach((k, i) => {
      leaders[k.follow]!.push(i);
      followers[k.lead]!.push(i);
    });
    const waiting = leaders.map((l) => l.length);
    const done = new Array<boolean>(n).fill(false);
    const order: number[] = [];
    const ready = byId.filter((i) => waiting[i] === 0);
    let head = 0;
    while (order.length < n) {
      if (head === ready.length) {
        // Leaders in a ring: orders decided at different times along different stretches disagree.
        // Break it at the lowest id left; it is worked out with the leaders already done.
        const i = byId.find((x) => !done[x])!;
        ready.push(i);
        waiting[i] = 0;
      }
      const i = ready[head++]!;
      if (done[i]) continue;
      done[i] = true;
      order.push(i);
      for (const k of followers[i]!) {
        const f = links[k]!.follow;
        if (!done[f] && --waiting[f]! === 0) ready.push(f);
      }
    }
    // A ring's broken links stay: their leaders are worked out later, so the follower uses where they were.
    return { links, order, leaders };
  }

  /**
   * Whether runners p and q (p's id first) share a track now and are close enough along it to be a
   * pair, and if so which leads: the link, with the order recorded in `next`.
   */
  private pair(runners: readonly Runner[], p: number, q: number, next: Map<string, Order>): Link | null {
    const P = runners[p]!;
    const Q = runners[q]!;
    if (P.agency !== Q.agency) return null;
    const reach = Math.max(P.tail + Q.nose, Q.tail + P.nose) + GAP_MARGIN_METRES;
    let run: Run | null = null;
    /** Where Q is, along P's track. */
    let qOnP = Q.m;
    if (P.lt !== Q.lt) {
      for (const r of this.shared.runs(P.lt, Q.lt)) {
        const a0 = r.a[0]!;
        const a1 = r.a[r.a.length - 1]!;
        const q1 = mapAlong(r.b, r.a, Q.m);
        // Both on the run, or one on it and the other coming onto it or just gone off it: a train
        // waits short of a junction for the one in front to clear it, and that one's rear is still
        // on the shared track a train's length after its lead car has turned off.
        const pIn = P.m >= a0 && P.m <= a1;
        const qIn = Q.m >= r.b[0]! && Q.m <= r.b[r.b.length - 1]!;
        if ((pIn || qIn) && P.m >= a0 - reach && P.m <= a1 + reach && q1 >= a0 - reach && q1 <= a1 + reach) {
          run = r;
          qOnP = q1;
          break;
        }
      }
      if (!run) return null;
    }
    const ahead = P.m - qOnP; // P ahead of Q by this much (negative: behind)
    const gapPLeads = P.tail + Q.nose + GAP_MARGIN_METRES;
    const gapQLeads = Q.tail + P.nose + GAP_MARGIN_METRES;
    if (Math.abs(ahead) > reach + REACH_METRES) return null;
    const key = `${P.id} ${Q.id}`;
    const old = this.orders.get(key);
    let lead: string;
    if (old && old.a === P.key && old.b === Q.key && old.ea === P.epoch && old.eb === Q.epoch) lead = old.lead;
    else if (P.shown !== Q.shown) {
      // The one not drawn there yet (new, or landing) goes in front only if it fits there.
      const fresh = P.shown ? Q : P;
      const fits = (P.shown ? -ahead : ahead) >= (P.shown ? gapQLeads : gapPLeads);
      lead = fits ? fresh.id : (P.shown ? P : Q).id;
    } else lead = ahead > 0 ? P.id : ahead < 0 ? Q.id : P.id; // level: the lower id leads
    next.set(key, { lead, a: P.key, b: Q.key, ea: P.epoch, eb: Q.epoch, since: old && old.lead === lead ? old.since : undefined });
    const pLeads = lead === P.id;
    if (!run) return { lead: pLeads ? p : q, follow: pLeads ? q : p, xs: null, ys: null, gap: pLeads ? gapPLeads : gapQLeads };
    return pLeads ? { lead: p, follow: q, xs: run.a, ys: run.b, gap: gapPLeads } : { lead: q, follow: p, xs: run.b, ys: run.a, gap: gapQLeads };
  }

  /**
   * After the frame's places are worked out: followers to let past their leaders. A follower goes
   * past when its plan (where its fix and stops have it now, `planned`, metres along its track) has
   * had it far enough past the leader to fit there, with slack, for SWAP_SEC, and the leader is not
   * itself held by one in front. Returns the runners to fade across (VehicleMotion.jump): once they
   * have, each is landing where its plan has it, and the pair's order is decided afresh from there.
   */
  settle(runners: readonly Runner[], plan: Plan, at: readonly number[], planned: readonly (number | null)[], held: readonly boolean[], now: number): number[] {
    const jump: number[] = [];
    for (const k of plan.links) {
      const L = runners[k.lead]!;
      const F = runners[k.follow]!;
      const key = L.id < F.id ? `${L.id} ${F.id}` : `${F.id} ${L.id}`;
      const o = this.orders.get(key);
      const goal = planned[k.follow];
      if (!o || goal === null || goal === undefined || L.landing || F.landing) continue;
      const room = toLeader(k, goal) - at[k.lead]! >= F.tail + L.nose + GAP_MARGIN_METRES + SWAP_SLACK_METRES;
      if (!room || held[k.lead]) {
        o.since = undefined;
        continue;
      }
      o.since ??= now;
      if (now - o.since < SWAP_SEC || jump.includes(k.follow)) continue;
      o.since = undefined;
      jump.push(k.follow);
    }
    return jump;
  }
}
