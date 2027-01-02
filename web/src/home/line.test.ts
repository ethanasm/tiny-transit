import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { followers } from "@tms/shared";
import { type NextStop, nextStops } from "@tms/shared/city-planner";
import { alongLine, beside, gapText } from "./line";

const stops = ["A", "B", "C", "D", "E", "F"].map((name, i) => ({ name, x: i * 100, y: 0 }));
/** Two minutes from stop to stop. */
const calls = (from: number, at: number, predicted = true) => stops.slice(from).map((s, i) => ({ ...s, at: at + i * 120, minutes: Math.max(0, Math.floor((at + i * 120 - 1000) / 60)), predicted })) as unknown as NextStop[];
const set = (theirs: Record<string, readonly NextStop[]>, places: Record<string, number> = {}) => alongLine(
  { direction: 0, stops, ids: Object.keys(theirs).filter((k) => k.startsWith("b")), ahead: Object.keys(theirs).filter((k) => k.startsWith("a")) }, { id: "own" },
  new Map(Object.keys(theirs).map((k) => [k, { x: places[k] ?? 0, y: 0, destination: "F" }])), (id) => id === "own" ? calls(3, 1000) : theirs[id]!);
const shape = (list: ReturnType<typeof set>) => list.map((s) => s.stop.name + s.trains.map((t) => t === "own" ? "*" : ` ${t.id}:${t.gap ?? "?"}`).join(""));

it("puts each where it is on the line, with the time between them at a stop that both come to", () => {
  const list = set({ b1: calls(2, 1240), b2: calls(0, 1480), a1: calls(4, 1000) });
  expect(shape(list)).toEqual(["A b2:14", "B", "C b1:6", "D*", "E a1:2", "F"]);
  expect(list.map((s) => s.call?.at)).toEqual([undefined, undefined, undefined, 1000, 1120, 1240]);
  expect(beside(list).map((t) => t.id)).toEqual(["a1", "b1"]);
});

it("keeps the order on the track, and gives no time that it doesn't have", () => {
  expect(shape(set({ b1: [], b2: calls(3, 900) }, { b1: 210 }))).toEqual(["A", "B", "C b2:? b1:?", "D*", "E", "F"]);
  expect(beside(set({ b1: [] }))).toEqual([expect.objectContaining({ id: "b1", side: "behind" })]);
});

it("rounds the interval once, even when the two countdowns cross a minute boundary at different times", () => {
  for (const seconds of [7, 21, 36]) {
    const due = (at: number) => ({ ...stops[0]!, at, minutes: Math.floor((at - seconds) / 60), predicted: true });
    const line = alongLine({ direction: 0, stops, ids: ["behind"], ahead: ["ahead"] }, { id: "own" },
      new Map(), (id) => [due(720 + (id === "own" ? 0 : id === "ahead" ? -558 : 558))]);
    expect(beside(line).map((t) => t.gap)).toEqual([9, 9]);
  }
  expect(beside(set({ b1: calls(3, 1090) }))[0]?.gap).toBe(2);
});

it("says when a time is worked out", () => {
  expect(gapText({ side: "behind", gap: 6, about: true })).toBe("Expected ~6 min behind");
  expect(gapText({ side: "ahead", gap: 0, about: true })).toBe("Expected <1 min ahead");
  expect(gapText({ side: "behind", about: true })).toBe("Behind");
});

it("supports every gap with two forecasts at a shared stop on a recorded morning", () => {
  const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  const { recordedAt, frames: [{ changed }] } = read("../../public/demo/sf.json"), rail = read("../../public/sf/rail.json"), now = recordedAt + 65;
  const routes: Parameters<typeof followers>[0][] = [...rail.routes, ...read("../../public/sf/bus.json").routes.filter((r: { line: string }) => !r.line.includes(":"))];
  let compared = 0;
  const wrong: string[] = [];
  for (const route of routes) {
    const fixes = changed.filter((v: { line: string; time: number }) => v.line === route.line && now - v.time < 120);
    const calls = new Map<string, NextStop[]>(fixes.map((f: { id: string }) => [f.id, nextStops(route as Parameters<typeof nextStops>[0], f as Parameters<typeof nextStops>[1], now)]));
    for (const own of fixes) {
      const list = alongLine(followers(route, rail.stops, fixes, own.id, now), own, new Map(fixes.map((f: { id: string }) => [f.id, f])), (id) => calls.get(id)!);
      // A corner that the line passes twice has its own time each time, so they only go up.
      const times = list.flatMap((s) => s.call?.at ?? []);
      if (times.some((at, i) => at < (times[i - 1] ?? 0))) wrong.push(`${own.id} on the ${route.line} has times out of order`);
      if (times.length < calls.get(own.id)!.length) wrong.push(`${own.id} on the ${route.line} has ${times.length} of ${calls.get(own.id)!.length} times`);
      list.forEach(({ trains }, i) => trains.forEach((t) => {
        if (t === "own" || t.gap === undefined) return;
        compared++;
        // Check the interval against the timestamps to within half a minute.
        const seconds = t.gap * 60;
        const supported = list.some(({ stop, call }) => call && calls.get(t.id)!.some((other) => {
          if (other.name !== stop.name || Math.hypot(other.x - stop.x, other.y - stop.y) >= 30) return false;
          const interval = t.side === "ahead" ? call.at - other.at : other.at - call.at;
          return interval >= 0 && interval >= seconds - 30 && interval < seconds + 30;
        }));
        if (!supported) wrong.push(`${own.id} to ${t.id}: ${t.gap} min ${t.side}`);
        // One behind is before the open one's place, and one ahead is not.
        const here = list.findIndex((s) => s.trains.includes("own"));
        if (t.side === "behind" ? i > here : i < here) wrong.push(`${own.id} ${t.id} is out of place`);
      }));
    }
  }
  expect(wrong).toEqual([]);
  expect(compared).toBeGreaterThan(100);
});
