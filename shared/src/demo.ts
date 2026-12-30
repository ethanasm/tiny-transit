// The recording shown before someone subscribes: a few minutes of the All SF feed, played as if it
// were happening now, over and over.

/** A vehicle as the feed sends it. Only its times matter here. */
export interface FeedVehicle {
  id: string;
  time: number;
  [key: string]: unknown;
}

export interface DemoFrame {
  /** Seconds into the recording. */
  at: number;
  /** Vehicles that are new or have moved on since the frame before, and the ids of those that left. */
  changed: FeedVehicle[];
  gone: string[];
  upcoming: unknown[];
}

export interface DemoRecording {
  /** Unix seconds. */
  recordedAt: number;
  seconds: number;
  frames: DemoFrame[];
}

export function changes(before: FeedVehicle[], after: FeedVehicle[]): Pick<DemoFrame, "changed" | "gone"> {
  const was = new Map(before.map((v) => [v.id, JSON.stringify(v)]));
  const now = new Set(after.map((v) => v.id));
  return { changed: after.filter((v) => was.get(v.id) !== JSON.stringify(v)), gone: before.filter((v) => !now.has(v.id)).map((v) => v.id) };
}

/** Moves every Unix time in a piece of the feed, wherever it sits, and leaves all else alone. */
export function shifted(value: unknown, by: number): unknown {
  if (typeof value === "number") return value > 1e9 ? value + by : value;
  if (Array.isArray(value)) return value.map((v) => shifted(v, by));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shifted(v, by)]));
  return value;
}

/** The feed at a moment, given in Unix seconds, for a recording that began playing at `began`. */
export function playDemo(recording: DemoRecording, began: number): (now: number) => { round: number; vehicles: FeedVehicle[]; upcoming: unknown[] } {
  return (now) => {
    const round = Math.max(0, Math.floor((now - began) / recording.seconds));
    const start = began + round * recording.seconds;
    const vehicles = new Map<string, FeedVehicle>();
    let upcoming: unknown[] = [];
    for (const frame of recording.frames) {
      if (frame.at > 0 && start + frame.at > now) break;
      for (const id of frame.gone) vehicles.delete(id);
      for (const v of frame.changed) vehicles.set(v.id, v);
      upcoming = frame.upcoming;
    }
    const by = Math.round(start - recording.recordedAt);
    return { round, ...(shifted({ vehicles: [...vehicles.values()], upcoming }, by) as { vehicles: FeedVehicle[]; upcoming: unknown[] }) };
  };
}
