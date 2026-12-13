import type { Snapshot, StaticData } from "@tms/shared";
import staticSample from "@tms/shared/fixtures/static.sample.json";
import snapshotSample from "@tms/shared/fixtures/snapshot.sample.json";

// Optional files that workstream A adds later; globs so the page builds without them.
const recordedSnapshot = import.meta.glob<Snapshot>("../../../shared/fixtures/snapshot.recorded.json", { import: "default" });
const builtStatic = import.meta.glob<StaticData>("../../../shared/data/static.json", { import: "default" });

const first = async <T>(g: Record<string, () => Promise<T>>): Promise<T | null> => {
  const f = Object.values(g)[0];
  return f ? f() : null;
};

/**
 * The data for `?fixture=1`: the recorded snapshot with the corridor's built static data when both
 * exist, else the hand-placed sample that lines up with the placeholder map. `?fixture=sample`
 * always takes the sample.
 */
export async function fixtureData(which: string | null): Promise<{ staticData: StaticData; snapshot: Snapshot }> {
  if (which !== "sample") {
    const [snapshot, staticData] = await Promise.all([first(recordedSnapshot), first(builtStatic)]);
    if (snapshot && staticData) return { staticData, snapshot };
  }
  return { staticData: staticSample as unknown as StaticData, snapshot: snapshotSample as unknown as Snapshot };
}

/** Static corridor data from the service, falling back to the built file, then the sample. */
export async function liveStatic(url: string): Promise<StaticData> {
  try {
    const r = await fetch(url);
    if (r.ok) return (await r.json()) as StaticData;
  } catch {
    // fall through
  }
  return (await first(builtStatic)) ?? (staticSample as unknown as StaticData);
}
