import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { setBuses } from "./city-bus";
import { runs } from "./city-lines";
import { nearby } from "./city-nearby";
import type { Vehicle } from "./city-planner";
import { readyFrom } from "./city-ready";

const read = (path: string) => JSON.parse(readFileSync(new URL(`../../web/public/${path}`, import.meta.url), "utf8"));
const { recordedAt: now, frames: [{ changed }] } = read("demo/sf.json") as { recordedAt: number; frames: [{ changed: Vehicle[] }] };
setBuses(read("sf/bus.json").routes);

describe("the walk to a line", () => {
  const stops = [...new Map(runs.flatMap((r) => r.calls).map((c) => [c.name, c])).values()].filter((_, i) => i % 4 === 0);
  it("is what the list of nearby stops takes off for it", () => {
    let trains = 0, buses = 0;
    for (const { x, y } of stops) {
      const here = { name: "Here", detail: "", x: x + 9, y: y + 5 }, ready = readyFrom(here);
      for (const stop of nearby(here, changed, now)) for (const { leave, times: [first] } of stop.lines) {
        const { ready: minutes, walk } = ready(stop, first!)!;
        expect([stop.name, first!.line, Math.floor((first!.at - now) / 60 - minutes!)]).toEqual([stop.name, first!.line, leave]);
        if (first!.mode !== "bus") expect(walk).toBeGreaterThanOrEqual(stop.walk);
        if (first!.mode === "bus") buses++;
        else trains++;
      }
    }
    expect([trains > 50, buses > 50]).toEqual([true, true]);
  });
  it("differs between the lines of one station, and is known far away", () => {
    const glen = runs.find((r) => r.line === "Yellow")!.calls.find((c) => c.name === "Glen Park")!;
    const ready = readyFrom({ name: "Here", detail: "", x: glen.x, y: glen.y });
    expect(ready(glen, { line: "J", mode: "metro", direction: 0 })).not.toEqual(ready(glen, { line: "Yellow", mode: "bart", direction: 0 }));
    const pier = runs.find((r) => r.line === "N")!.calls.find((c) => c.name === "Embarcadero")!;
    const far = [0, 1].flatMap((direction) => ready(pier, { line: "N", mode: "metro", direction })?.walk ?? []);
    expect(far.length).toBeGreaterThan(0);
    for (const walk of far) expect(walk).toBeGreaterThan(60);
  });
});
