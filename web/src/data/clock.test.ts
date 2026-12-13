import { describe, expect, it } from "vitest";
import { ServerClock } from "./clock";

function fakeTime(wallSeconds: number) {
  let mono = 50_000; // ms, arbitrary start
  let wall = wallSeconds * 1000;
  return {
    monotonic: () => mono,
    wall: () => wall,
    advance(ms: number) {
      mono += ms;
      wall += ms;
    },
  };
}

describe("ServerClock", () => {
  it("counts from the snapshot's generatedAt, not the phone's wall clock", () => {
    const generatedAt = 1_797_129_000;
    const t = fakeTime(generatedAt + 600); // phone clock 10 minutes fast
    const clock = new ServerClock(t.monotonic, t.wall);
    clock.sync(generatedAt);
    expect(clock.now()).toBe(generatedAt);
    t.advance(42_500);
    expect(clock.now()).toBeCloseTo(generatedAt + 42.5, 6);
  });

  it("is unaffected by the phone clock being changed after the snapshot arrived", () => {
    const generatedAt = 1_797_129_000;
    const t = fakeTime(generatedAt);
    let wallShift = 0;
    const clock = new ServerClock(t.monotonic, () => t.wall() + wallShift);
    clock.sync(generatedAt);
    t.advance(10_000);
    wallShift = -3_600_000; // user moves the phone clock back an hour
    expect(clock.now()).toBeCloseTo(generatedAt + 10, 6);
  });

  it("restarts from each new snapshot", () => {
    const t = fakeTime(1000);
    const clock = new ServerClock(t.monotonic, t.wall);
    clock.sync(1000);
    t.advance(15_000);
    clock.sync(2000);
    t.advance(1_000);
    expect(clock.now()).toBeCloseTo(2001, 6);
  });

  it("is not set back by a snapshot that was late arriving", () => {
    // One on time, then one generated 3 s before it arrived: the clock stays where the first put it.
    const t = fakeTime(1000);
    const clock = new ServerClock(t.monotonic, t.wall);
    clock.sync(1000);
    t.advance(15_000);
    clock.sync(1012);
    expect(clock.now()).toBeCloseTo(1015, 6);
    // A snapshot that puts it further on does move it on.
    t.advance(15_000);
    clock.sync(1030.5);
    expect(clock.now()).toBeCloseTo(1030.5, 6);
  });

  it("goes by the snapshots of the last two minutes", () => {
    const t = fakeTime(1000);
    const clock = new ServerClock(t.monotonic, t.wall);
    clock.sync(1002);
    for (let i = 0; i < 8; i++) {
      t.advance(15_000);
      clock.sync(t.wall() / 1000);
    }
    expect(clock.now()).toBeCloseTo(1002 + 120, 6); // still within two minutes of the first
    t.advance(15_000);
    clock.sync(t.wall() / 1000);
    expect(clock.now()).toBeCloseTo(1135, 6);
  });

  it("falls back to the phone clock before any snapshot", () => {
    const t = fakeTime(1234);
    expect(new ServerClock(t.monotonic, t.wall).now()).toBe(1234);
  });
});
