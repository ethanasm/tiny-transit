import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { beforeAll, describe, expect, it } from "vitest";
import { board, search, setBuses } from "./city-planner";
import { network } from "./city-places";
import { stopDepartures, type StopLine, type WatchedStop } from "./stop-departures";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const bus = JSON.parse(read("web/public/sf/bus.json")), demo = JSON.parse(read("web/public/demo/sf.json"));
const now: number = demo.recordedAt;
const { changed: vehicles, upcoming } = demo.frames[0];
const text = JSON.stringify({ vehicles, upcoming, stale: { muni: false, bart: false } });
const at = (name: string): WatchedStop => {
  const { x, y } = (network as unknown as { rail: { stops: WatchedStop[] } }).rail.stops.find(s => s.name === name)!;
  return { name, x, y };
};
const times = (rows: StopLine[]) => rows.flatMap(r => r.times.map(t => `${r.line} ${t.at}`)).sort();

describe("a stop's departures for the widget", () => {
  beforeAll(() => void setBuses(bus.routes));

  it("has the times of the app's board", () => {
    const rows = stopDepartures(text, at("Powell"), now);
    const listed = [...vehicles, ...upcoming.map((t: object) => ({ ...t, x: 0, y: 0, angle: 0 }))];
    const shown = board(at("Powell"), listed, now).arrivals.filter(a => a.at >= now);
    expect(new Set(rows.map(r => r.mode)).size).toBeGreaterThan(1);
    expect(times(rows).length).toBeGreaterThan(20);
    for (const time of times(rows)) expect(shown.map(a => `${a.line} ${a.at}`)).toContain(time);
    for (const r of rows) {
      const own = shown.filter(a => a.line === r.line).map(a => a.at);
      expect(own).toContain(r.times[0]!.at);
      expect(r.times.map(t => t.at)).toEqual(r.times.map(t => t.at).sort((a, b) => a - b));
      // Only Muni's own times are live.
      if (r.mode === "bart") expect(r.times.some(t => t.live)).toBe(false);
    }
    expect(rows.map(r => r.times[0]!.at)).toEqual(rows.map(r => r.times[0]!.at).sort((a, b) => a - b));
  });

  it("gives the same answers from the script in the app, at train and bus stops", () => {
    const script = runInNewContext(read("shared/data/stop-departures.js") + "\nStopDepartures");
    const corner = bus.routes.find((r: { line: string }) => r.line === "22").stops[10];
    const stops = [...["Powell", "Castro", "Church", "West Portal", "4th & King", "Van Ness"].map(at), { name: corner.name, x: corner.x, y: corner.y }];
    for (const stop of stops) {
      const rows = stopDepartures(text, stop, now);
      expect(rows.length, stop.name).toBeGreaterThan(0);
      expect(JSON.parse(JSON.stringify(script.stopDepartures(text, stop, now)))).toEqual(rows);
    }
  });

  it("keeps to the lines and the way out that a commute takes", () => {
    const all = stopDepartures(text, at("Castro"), now);
    expect(new Set(all.map(r => r.toward))).toEqual(new Set(["Downtown", "West Portal"]));
    const rows = stopDepartures(text, { ...at("Castro"), lines: ["K", "M"], toward: "Downtown" }, now);
    expect(rows).toEqual(all.filter(r => "KM".includes(r.line) && r.toward === "Downtown"));
    expect(rows.length).toBeGreaterThan(0);
  });

  it("leaves out trains that end at the stop", () => {
    const signs = stopDepartures(text, at("Embarcadero"), now).map(r => r.destination);
    expect(board(at("Embarcadero"), vehicles, now).arrivals.some(a => a.destination === "Embarcadero Station")).toBe(true);
    expect(signs).not.toContain("Embarcadero");
  });

  it("marks only the lines of an agency whose data is behind", () => {
    const rows = stopDepartures(JSON.stringify({ vehicles, upcoming, stale: { muni: true, bart: false } }), at("Powell"), now);
    for (const r of rows) expect(r.behind, r.line).toBe(r.mode !== "bart");
  });

  it("has nothing without vehicles, and refuses what isn't a feed", () => {
    expect(stopDepartures(`{"vehicles":[]}`, at("Powell"), now)).toEqual([]);
    expect(() => stopDepartures(`{"error":"subscription needed"}`, at("Powell"), now)).toThrow();
    expect(search("Powell")[0]!.name).toBe("Powell");
  });
});
