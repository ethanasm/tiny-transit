import { describe, expect, it } from "vitest";
import { changes, type DemoRecording, playDemo } from "./demo";
import shipped from "../../public/demo/sf.json?raw";

const T = 1_800_000_000;
const recording: DemoRecording = {
  recordedAt: T, seconds: 60,
  frames: [
    { at: 0, changed: [{ id: "a", time: T - 5, x: 10, previous: { x: 1, time: T - 65 }, stops: { Castro: T + 90 } }, { id: "b", time: T - 9 }], gone: [], upcoming: [{ id: "u", time: T }] },
    { at: 15, changed: [{ id: "a", time: T + 10, x: 20 }], gone: ["b"], upcoming: [] },
  ],
};

describe("the recorded demo", () => {
  it("records only what changed", () => {
    const a = { id: "a", time: 1 }, b = { id: "b", time: 1 };
    expect(changes([a, b], [{ ...a }, { id: "c", time: 2 }])).toEqual({ changed: [{ id: "c", time: 2 }], gone: ["b"] });
  });
  it("plays as if it were happening now, with every time moved and nothing else", () => {
    const began = T + 86_400;
    const play = playDemo(recording, began);
    expect(play(began)).toEqual({
      round: 0, upcoming: [{ id: "u", time: began }],
      vehicles: [{ id: "a", time: began - 5, x: 10, previous: { x: 1, time: began - 65 }, stops: { Castro: began + 90 } }, { id: "b", time: began - 9 }],
    });
    expect(play(began + 20)).toEqual({ round: 0, upcoming: [], vehicles: [{ id: "a", time: began + 10, x: 20 }] });
  });
  it("starts over at the end, still in step with the clock", () => {
    const play = playDemo(recording, T);
    expect(play(T + 60)).toMatchObject({ round: 1, vehicles: [{ id: "a", time: T + 55, x: 10 }, { id: "b" }] });
  });
  it("ships a recording with vehicles on the move and no feed left behind", () => {
    const real = JSON.parse(shipped) as DemoRecording;
    expect(real.frames.length).toBeGreaterThan(real.seconds / 15 - 1);
    expect(real.frames.slice(1).every((f) => f.changed.length > 0)).toBe(true);
    const play = playDemo(real, T);
    for (const at of [0, real.seconds / 2, real.seconds - 1]) {
      const { vehicles } = play(T + at);
      expect(vehicles.length).toBeGreaterThan(100);
      expect(vehicles.filter((v) => T + at - v.time < 300).length).toBeGreaterThan(vehicles.length * .8);
    }
  });
});
