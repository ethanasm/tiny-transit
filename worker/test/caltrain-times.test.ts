import { describe, expect, it } from "vitest";
import raw from "../src/caltrain-departures.json";
import { caltrainStops } from "../src/caltrain-times";

const trains = raw.trains as unknown as Record<string, [number, number]>;

const la = (iso: string) => Date.parse(iso + "-08:00") / 1000;
const [leaves, next] = trains["518"]!;
const due = la("2026-12-29T00:00:00") + leaves * 60;

describe("caltrainStops", () => {
  it("turns a train's timetable into times on the day of its report", () => {
    const stops = { "4th & King": due, "22nd Street": due + (next - leaves) * 60 };
    expect(caltrainStops("518", due - 1500)).toEqual(stops);
    expect(caltrainStops("518", due + 60)).toEqual(stops);
    // In summer time too.
    const summer = Date.parse("2026-07-01T00:00:00-07:00") / 1000 + leaves * 60;
    expect(caltrainStops("518", summer - 600)!["4th & King"]).toBe(summer);
  });

  it("claims nothing for a late, early or unknown train, or once the timetable has ended", () => {
    expect(caltrainStops("518", due + 61)).toBeUndefined();
    expect(caltrainStops("518", due - 4 * 3600)).toBeUndefined();
    expect(caltrainStops("", due)).toBeUndefined();
    expect(caltrainStops("toString", due)).toBeUndefined();
    expect(caltrainStops("518", due + 400 * 86400)).toBeUndefined();
  });

  it("finds a train due after midnight from either side of it", () => {
    const [train, [at]] = Object.entries(trains).find(([, t]) => t[0] >= 1440)!;
    const midnight = la("2026-12-30T00:00:00");
    for (const time of [midnight - 600, midnight + 60]) expect(caltrainStops(train, time)!["4th & King"]).toBe(midnight + (at - 1440) * 60);
  });
});
