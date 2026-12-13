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
    // One on time, then one generated 3 s before it arrived: the clock stays where the first put
    // it, less the first one's lead fading by 0.01 s for each of the 15 s between them.
    const t = fakeTime(1000);
    const clock = new ServerClock(t.monotonic, t.wall);
    clock.sync(1000);
    t.advance(15_000);
    clock.sync(1012);
    expect(clock.now()).toBeCloseTo(1015 - 0.15, 6);
    // A snapshot that puts it further on does move it on.
    t.advance(15_000);
    clock.sync(1030.5);
    expect(clock.now()).toBeCloseTo(1030.5, 6);
  });

  it("lets go of an early-looking snapshot's lead slowly", () => {
    // One reply 2 s fresher than all the ones after it: its lead shrinks by 0.01 s for each second
    // since, a little at each snapshot, until the later ones win. Never a step back of a second.
    const t = fakeTime(1000);
    const clock = new ServerClock(t.monotonic, t.wall);
    clock.sync(1002);
    let last = clock.now();
    for (let i = 1; i <= 14; i++) {
      t.advance(15_000);
      clock.sync(t.wall() / 1000);
      const lead = Math.max(0, 2 - ServerClock.LEAD_DECAY * 15 * i);
      expect(clock.now()).toBeCloseTo(t.wall() / 1000 + lead, 6);
      expect(clock.now() - last).toBeGreaterThan(15 - 0.2);
      last = clock.now();
    }
  });

  it.each([240, 300])("goes back at most half a second after a %i s gap with no snapshot", (gap) => {
    // On-time polls 0.3 s late, then the app away for minutes, then a reply 3.5 s late.
    const t = fakeTime(1000);
    const clock = new ServerClock(t.monotonic, t.wall);
    for (let i = 0; i < 20; i++) {
      clock.sync(t.wall() / 1000 - 0.3);
      t.advance(15_000);
    }
    t.advance(gap * 1000 - 15_000);
    const before = clock.now();
    clock.sync(t.wall() / 1000 - 3.5);
    const step = before - clock.now();
    expect(step).toBeGreaterThanOrEqual(0);
    expect(step).toBeLessThanOrEqual(ServerClock.MAX_LOST_PER_SNAPSHOT + 1e-9);
  });

  it("falls back to the phone clock before any snapshot", () => {
    const t = fakeTime(1234);
    expect(new ServerClock(t.monotonic, t.wall).now()).toBe(1234);
  });
});
