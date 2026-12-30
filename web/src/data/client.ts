import type { Snapshot } from "@tms/shared";
import { liveFetch } from "./access";
import { type ServerClock, clock as defaultClock } from "./clock";

export type Status = "ok" | "reconnecting";

export interface Visibility {
  readonly hidden: boolean;
  addEventListener(type: "visibilitychange", f: () => void): void;
  removeEventListener(type: "visibilitychange", f: () => void): void;
}

export interface PollOptions {
  url: string;
  everyMs: number;
  /** Replaces the fetch of `url`, e.g. with a fixture replay. */
  load?: () => Promise<Snapshot>;
  onStatus?: (s: Status) => void;
  clock?: ServerClock;
  visibility?: Visibility;
}

async function fetchSnapshot(url: string): Promise<Snapshot> {
  const r = await liveFetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`snapshot: HTTP ${r.status}`);
  const s = (await r.json()) as Snapshot;
  if (typeof s.generatedAt !== "number" || !Array.isArray(s.vehicles) || !Array.isArray(s.trips)) throw new Error("snapshot: unexpected shape");
  return s;
}

/**
 * Fetch a snapshot now and every `everyMs` while the page is visible; stop while it is hidden and
 * fetch at once when it comes back. A failed fetch keeps the last snapshot (onSnapshot is simply
 * not called) and reports "reconnecting". Returns a function that stops polling.
 */
export function startPolling(onSnapshot: (s: Snapshot) => void, opts: PollOptions): () => void {
  const load = opts.load ?? (() => fetchSnapshot(opts.url));
  const clock = opts.clock ?? defaultClock;
  const vis = opts.visibility ?? document;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let inFlight = false;

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = stopped || vis.hidden ? null : setTimeout(tick, opts.everyMs);
  };
  const tick = async () => {
    if (stopped || vis.hidden || inFlight) return;
    inFlight = true;
    try {
      const s = await load();
      if (stopped) return;
      clock.sync(s.generatedAt);
      onSnapshot(s);
      opts.onStatus?.("ok");
    } catch {
      if (!stopped) opts.onStatus?.("reconnecting");
    } finally {
      inFlight = false;
      schedule();
    }
  };
  const onVis = () => {
    if (vis.hidden) {
      if (timer) clearTimeout(timer);
      timer = null;
    } else void tick();
  };
  vis.addEventListener("visibilitychange", onVis);
  void tick();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    vis.removeEventListener("visibilitychange", onVis);
  };
}

/**
 * A stand-in for the snapshot service: the recorded snapshot replayed as if it was generated when
 * the page opened (`startAt` seconds into the run), with the server clock moving on at each poll.
 * After `loopSeconds` the run starts over, so a page left open keeps showing movement.
 */
export function replayFixture(raw: Snapshot, o: { wallNow?: () => number; loopSeconds?: number; startAt?: number } = {}): () => Promise<Snapshot> {
  const wallNow = o.wallNow ?? (() => Date.now() / 1000);
  const loop = o.loopSeconds ?? 420;
  const t0 = wallNow() - (o.startAt ?? 0); // wall time of replay second 0
  return async () => {
    const r = wallNow() - t0;
    const k = Math.floor(r / loop);
    const shift = Math.round(t0 + k * loop - raw.generatedAt);
    return {
      ...raw,
      generatedAt: raw.generatedAt + shift + (r - k * loop),
      vehicles: raw.vehicles.map((v) => ({ ...v, fixTime: v.fixTime + shift })),
      trips: raw.trips.map((t) => ({ ...t, stops: t.stops.map((s) => ({ ...s, arrive: s.arrive + shift, depart: s.depart + shift })) })),
      fetchedAt: {
        muniPositions: raw.fetchedAt.muniPositions === null ? null : raw.fetchedAt.muniPositions + shift,
        muniTrips: raw.fetchedAt.muniTrips === null ? null : raw.fetchedAt.muniTrips + shift,
        bart: raw.fetchedAt.bart === null ? null : raw.fetchedAt.bart + shift,
      },
    };
  };
}
