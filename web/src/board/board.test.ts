import type { Arrival, CommuteNow, Leg } from "@tms/shared/city-planner";
import type { CityContext } from "@tms/shared/city-weather";
import { describe, expect, it } from "vitest";
import { Fresh, type Row } from "../home/times";
import { ALLOW, commuteRows, forecastLine, isNight, longAgo, paused, said, shown, soonest, statusLine } from "./rows";
import { kindOf, readSettings } from "./settings";

const NOW = Date.parse("2027-01-04T08:30:00-08:00") / 1000;
const arrival = (line: string, minutes: number, more: Partial<Arrival> = {}): Arrival =>
  ({ id: `${line}${minutes}`, line, mode: "metro", destination: "", minutes, direction: 0, at: NOW + minutes * 60, predicted: true, ...more });
const row = (line: string, ...times: Arrival[]): Row => ({ key: line, line, mode: times[0]?.mode ?? "metro", sign: line, direction: 0, times });

describe("the board's rows", () => {
  it("has the soonest lines first, those without a time last, and the same order once none has one", () => {
    const rows = [row("J", arrival("J", 9)), row("K"), row("N", arrival("N", 2)), row("M", arrival("M", 4)), row("L")];
    const four = soonest(rows, 4);
    expect(four.map((r) => r.line)).toEqual(["N", "M", "J", "K"]);
    expect(soonest(paused(four), 4).map((r) => r.line)).toEqual(["N", "M", "J", "K"]);
    expect(paused(four).every((r) => shown(r.times[0]).text === "—")).toBe(true);
  });

  it("writes minutes, and marks what isn't one of the agency's predictions", () => {
    expect(shown(arrival("N", 11)).text).toBe("11");
    expect(shown(arrival("N", 0)).text).toBe("Now");
    expect(shown(arrival("N", 11, { predicted: false })).text).toBe("~11");
    expect(shown(arrival("Yellow", 7, { mode: "bart" })).text).toBe("7");
    expect(shown(arrival("7", 12, { scheduled: true }))).toEqual({ text: "8:42", clock: true });
    expect(said(row("Yellow", arrival("Yellow", 7, { mode: "bart" }), arrival("Yellow", 22, { mode: "bart" })))).toBe("about 7 minutes, then about 22 minutes");
  });

  it("has each ride of a commute with that line's next one, and no name of a place that was saved", () => {
    const ride = (line: string, more: Partial<Leg>): Leg => ({
      kind: "ride", from: "My flat", to: "My work", path: [], minutes: 5, metres: 0, line, mode: "bus", destination: "UCSF Mission Bay", stops: 3, wait: 0,
      vehicleId: "v", startAt: NOW + 250, endAt: NOW + 600, predicted: true, ...more,
    });
    const later = (line: string, minutes: number) => ({ ...ride(line, {}), vehicleId: `${line}-${minutes}`, startAt: NOW + minutes * 60 }) as unknown as NonNullable<Leg["later"]>[number];
    const commute = { id: "c", name: "To the doctor", from: { name: "My flat", detail: "", lat: 0, lon: 0 }, to: { name: "My work", detail: "", lat: 0, lon: 0 }, avoid: [] };
    const walk = { ...ride("", {}), kind: "walk" as const };
    const now: CommuteNow = { state: "trip", commute, arriveAt: NOW + 900, trip: { minutes: 15, walking: 3, live: true, legs: [
      walk, ride("22", { later: [later("33", 9), later("22", 15)] }), ride("Yellow", { mode: "bart", vehicleId: "", destination: "Antioch" }),
    ] } };
    const rows = commuteRows(now, NOW);
    expect(rows.map((r) => [r.line, r.sign, ...r.times.map((t) => t.minutes)])).toEqual([["22", "UCSF Mission Bay", 4, 15], ["Yellow", "Antioch"]]);
    expect(JSON.stringify(rows)).not.toMatch(/My |doctor/);
    expect(commuteRows({ state: "none" }, NOW)).toEqual([]);
  });
});

describe("the line under the title", () => {
  const rows = [row("N", arrival("N", 4)), row("Yellow", arrival("Yellow", 7, { mode: "bart" }))];
  const line = (age: number, answered = NOW, stale?: { muni: boolean; bart: boolean }) =>
    statusLine(new Fresh([{ line: "N", time: NOW - age }, { line: "Yellow", time: NOW - 5 }], NOW, answered, stale, ALLOW).status(rows), rows, false, answered);

  it("says how old the oldest times are, and which are estimates", () => {
    expect(statusLine({ is: "live", age: 18 }, rows, false, NOW)).toBe("Updated 18s ago · Minutes · BART estimated");
    expect(statusLine({ is: "estimated", age: 130 }, [rows[0]!], false, NOW)).toBe("Updated 2 min ago · Minutes");
    expect(statusLine({ is: "quiet", checked: 3 }, [row("7", arrival("7", 12, { scheduled: true }))], false, NOW)).toBe("No live predictions · Clock times scheduled");
  });
  it("stands by a position as old as one can be between two reads, which the map no longer would", () => {
    expect(line(325)).toBe("Updated 5 min ago · Minutes · BART estimated");
    expect(new Fresh([{ line: "N", time: NOW - 325 }], NOW, NOW).has("N")).toBe(false);
    expect(new Fresh([{ line: "N", time: NOW - 335 }], NOW, NOW, undefined, ALLOW).has("N")).toBe(false);
    expect(new Fresh([{ line: "N", time: NOW - 5 }], NOW, NOW - 295, undefined, ALLOW).has("N")).toBe(false);
  });
  it("says when the last answer came while it is offline", () => {
    expect(statusLine({ is: "live", age: 1 }, rows, true, NOW)).toBe("Offline · Last update 8:30 · Times paused");
    expect(statusLine({ is: "old", last: NOW }, paused(rows), false, NOW)).toBe("Live times unavailable · Last update 8:30");
  });
  it("counts long ages in hours and days", () => {
    expect([40, 600, 3600, 50 * 3600].map(longAgo)).toEqual(["40s ago", "10 min ago", "1 hour ago", "2 days ago"]);
  });
});

it("has a forecast only from a neighborhood that has one, and calls it that", () => {
  const hours = [{ from: NOW - 60, to: NOW + 3600, temperature: 58.4 }];
  const context = (expires: number | null) => ({ generatedAt: NOW, source: "", neighborhoods: [{ id: "d", name: "Downtown", lat: 37.79, lon: -122.4, issued: NOW, checked: NOW, expires, hours }] }) as unknown as CityContext;
  const at = { lat: 37.792, lon: -122.397 };
  expect(forecastLine(context(NOW + 60), at, NOW)).toBe("Downtown · 58°F forecast");
  for (const none of [forecastLine(context(NOW - 1), at, NOW), forecastLine(context(null), at, NOW), forecastLine(undefined, at, NOW), forecastLine(context(NOW + 60), { lat: 37.7, lon: -122.5 }, NOW)]) expect(none).toBeNull();
});

it("dims from 10 PM to 6 AM in San Francisco", () => {
  const at = (time: string) => isNight(Date.parse(`2027-01-04T${time}:00-08:00`) / 1000);
  expect(["21:59", "22:00", "00:10", "05:59", "06:00"].map(at)).toEqual([false, true, true, true, false]);
});

it("reads back only settings that make sense", () => {
  const read = (kept: string | null) => readSettings({ getItem: () => kept, setItem: () => {}, removeItem: () => {} });
  const usual = { weather: false, dim: true };
  for (const bad of [null, "", "{", "null", "[]", '{"source":{"is":"stop","name":"A"},"spot":{"zoom":"2"}}']) expect(read(bad)).toEqual(usual);
  expect(readSettings(null)).toEqual(usual);
  const good = { source: { is: "stop", name: "Castro", x: 1, y: 2 }, weather: true, dim: false, spot: { zoom: 2, x: 3, y: 4 } };
  expect(read(JSON.stringify({ ...good, more: 1 }))).toEqual(good);
});

it("tells a TV from a tablet, a phone and a computer", () => {
  const kind = (userAgent: string, maxTouchPoints = 0) => kindOf({ userAgent, maxTouchPoints });
  expect(kind("Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0) AppleWebKit/537.36 TV Safari/537.36")).toBe("tv");
  expect(kind("Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/87 Safari/537.36")).toBe("tv");
  expect(kind("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", 5)).toBe("tablet");
  expect(kind("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15")).toBe("computer");
  expect(kind("Mozilla/5.0 (Linux; Android 14; SM-X710) Chrome/120 Safari/537.36")).toBe("tablet");
  expect(kind("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile/15E148 Safari/604.1", 5)).toBe("phone");
});
