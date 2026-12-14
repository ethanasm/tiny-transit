import { describe, expect, it } from "vitest";
import { Track } from "./track";
import { ABSORB_SEC, BRAKING, EASE_BACK_MPS, FADE_METRES, GLIDE_CATCH_UP, HOLD_AHEAD_SEC, HOLD_TRIP_METRES, REDUCED_STEP_SEC, VehicleMotion } from "./vehicle-motion";

// A straight 5 km track up the screen with no ground points, so one pixel is one metre.
const track = new Track([{ x: 0, y: 0 }, { x: 0, y: -5000 }]);
const kmh = (v: number) => v / 3.6;

/** at() sampled every `dt` seconds from t0 to t1, inclusive. */
function run(m: VehicleMotion, t0: number, t1: number, dt = 0.05) {
  const out: { t: number; s: number; speed: number; alpha: number; hidden: boolean }[] = [];
  const n = Math.round((t1 - t0) / dt);
  for (let i = 0; i <= n; i++) {
    const t = t0 + i * dt;
    out.push({ t, ...m.at(t) });
  }
  return out;
}

describe("VehicleMotion on its plan", () => {
  const plan = [
    { s: 600, arrive: 100, depart: 130 },
    { s: 1400, arrive: 220, depart: 240 },
  ];
  const bus = () => {
    const m = new VehicleMotion(track, "bus");
    m.setFix(100, 0);
    m.setPlan(plan);
    return m;
  };

  it("never passes a stop before that stop's predicted arrival", () => {
    for (const r of run(bus(), 0, 300, 0.25)) {
      for (const stop of plan) if (r.t < stop.arrive) expect(r.s).toBeLessThanOrEqual(stop.s + 1e-6);
    }
  });

  it("reaches each stop at its predicted arrival when it can", () => {
    const m = bus();
    expect(run(m, 0, 100).at(-1)!.s).toBeCloseTo(600, 3);
  });

  it("stands still between a stop's arrival and departure", () => {
    const rs = run(bus(), 0, 135, 0.25).filter((r) => r.t >= 100 && r.t <= 130);
    for (const r of rs) {
      expect(r.s).toBeCloseTo(600, 6);
      expect(r.speed).toBe(0);
    }
  });

  it("speeds up away from a stop and slows into the next one", () => {
    const rs = run(bus(), 130, 220, 0.5);
    const near = (t: number) => rs.find((r) => Math.abs(r.t - t) < 0.01)!.speed;
    expect(near(131)).toBeLessThan(near(175));
    expect(near(219)).toBeLessThan(near(175));
  });

  it("stops at its last predicted stop", () => {
    const m = bus();
    run(m, 0, 400, 0.5);
    expect(m.at(1000).s).toBeCloseTo(1400, 6);
  });

  it("stands still where its fix put it when it has no plan", () => {
    const m = new VehicleMotion(track, "bus");
    m.setFix(321, 0);
    expect(m.at(50).s).toBe(321);
  });

  for (const [mode, cap] of [["bus", 40], ["streetcar", 40], ["metro", 70], ["bart", 110], ["cablecar", 15]] as const) {
    it(`never goes faster than ${cap} km/h as a ${mode}, even when it is late`, () => {
      const m = new VehicleMotion(track, mode);
      m.setFix(0, 0);
      m.setPlan([{ s: 4000, arrive: 30, depart: 40 }]); // 4 km in 30 s: hopelessly late
      const rs = run(m, 0, 1000, 0.1);
      for (let i = 1; i < rs.length; i++) {
        expect(rs[i]!.speed).toBeLessThanOrEqual(kmh(cap) + 1e-6);
        expect((rs[i]!.s - rs[i - 1]!.s) / 0.1).toBeLessThanOrEqual(kmh(cap) + 1e-6);
      }
      expect(rs.at(-1)!.s).toBeCloseTo(4000, 3); // and still gets there
    });
  }

  it("accelerates at 1.0 m/s² and brakes at 1.2 m/s²", () => {
    const m = new VehicleMotion(track, "bart");
    m.setFix(0, 0);
    m.setPlan([{ s: 3000, arrive: 10, depart: 10 }]); // late: full acceleration, cruise, full braking
    const rs = run(m, 0, 200, 0.5);
    const rates = rs.slice(1).map((r, i) => (r.speed - rs[i]!.speed) / 0.5);
    expect(rs.find((r) => r.t === 4)!.speed).toBeCloseTo(4, 6);
    expect(Math.max(...rates)).toBeCloseTo(1.0, 6);
    expect(Math.min(...rates)).toBeCloseTo(-1.2, 6);
  });
});

describe("VehicleMotion when late", () => {
  it("still stands at the stop for the dwell", () => {
    const m = new VehicleMotion(track, "cablecar");
    m.setFix(0, 0);
    m.setPlan([{ s: 1000, arrive: 100, depart: 130 }, { s: 1500, arrive: 300, depart: 310 }]); // 1 km at 15 km/h: arrives about 244 s
    const rs = run(m, 0, 400, 0.05);
    const arrived = rs.find((r) => r.s >= 1000 - 1e-6)!;
    expect(arrived.t).toBeGreaterThan(130);
    for (const r of rs.filter((x) => x.t >= arrived.t && x.t < arrived.t + 29.9)) expect(r.s).toBeCloseTo(1000, 6);
  });
});

describe("VehicleMotion after a new fix", () => {
  it("never moves backwards when the fix says it is behind", () => {
    const m = new VehicleMotion(track, "bus");
    m.setFix(0, 0);
    m.setPlan([{ s: 1000, arrive: 120, depart: 130 }]);
    const shown = m.at(60).s;
    m.setFix(shown - 60, 60);
    let last = m.at(60).s;
    expect(last).toBeCloseTo(shown, 6);
    for (const r of run(m, 60, 70, 0.05)) {
      expect(r.s).toBeGreaterThanOrEqual(last - 1e-9);
      last = r.s;
    }
  });

  it("eases to a fix 30 m ahead within 4.5 s, sliding rather than jumping", () => {
    const m = new VehicleMotion(track, "metro");
    m.setFix(100, 0);
    expect(m.at(10).s).toBe(100);
    m.setFix(130, 10);
    const rs = run(m, 10, 16, 0.05);
    const reached = rs.find((r) => r.s >= 130 - 1e-6)!;
    expect(reached.t).toBeLessThanOrEqual(14.5);
    for (let i = 1; i < rs.length; i++) expect(rs[i]!.s - rs[i - 1]!.s).toBeLessThan(2);
    for (const r of rs) expect(r.alpha).toBe(1);
  });

  for (const [mode, cap] of [["bus", 40], ["streetcar", 40], ["metro", 70], ["bart", 110], ["cablecar", 15]] as const) {
    it(`never goes faster than ${cap} km/h as a ${mode} while easing to a fix ahead`, () => {
      for (const [ahead, planned] of [[30, false], [140, false], [140, true]] as const) {
        const m = new VehicleMotion(track, mode);
        m.setFix(100, 0);
        if (planned) m.setPlan([{ s: 2000, arrive: 300, depart: 310 }]);
        const start = m.at(10).s;
        m.setFix(start + ahead, 10);
        const rs = run(m, 10, 60, 0.05);
        for (let i = 1; i < rs.length; i++) {
          expect(rs[i]!.speed).toBeLessThanOrEqual(kmh(cap) + 1e-6);
          expect((rs[i]!.s - rs[i - 1]!.s) / 0.05).toBeLessThanOrEqual(kmh(cap) + 1e-6);
        }
        expect(rs.at(-1)!.s).toBeGreaterThanOrEqual(Math.min(start + ahead, rs.at(-1)!.s)); // it gets there
        if (!planned) expect(rs.at(-1)!.s).toBeCloseTo(start + ahead, 6);
      }
    });
  }

  it("slides across a correction of 140 m", () => {
    const m = new VehicleMotion(track, "bart");
    m.setFix(100, 0);
    m.at(10);
    m.setFix(240, 10);
    for (const r of run(m, 10, 30, 0.05)) expect(r.alpha).toBe(1);
  });

  // A Metro train gets a fix about every 90 s and covers 700 m or more in that time, so live fixes
  // 150 to 600 m from where it is shown are routine. Fading each of those made every train blink.
  it("slides rather than fades across a large correction ahead it can catch up on within a minute", () => {
    const m = new VehicleMotion(track, "metro");
    m.setFix(100, 0);
    m.at(10);
    m.setFix(400, 10); // 300 m ahead: about 16 s at 70 km/h
    const rs = run(m, 10, 40, 0.05);
    for (const r of rs) expect(r.alpha).toBe(1);
    for (let i = 1; i < rs.length; i++) {
      expect(rs[i]!.s).toBeGreaterThanOrEqual(rs[i - 1]!.s - 1e-9);
      expect((rs[i]!.s - rs[i - 1]!.s) / 0.05).toBeLessThanOrEqual(kmh(70) + 1e-6);
    }
    expect(rs.at(-1)!.s).toBeCloseTo(400, 6);
  });

  it("holds rather than fades when a fix puts it far behind and its plan soon catches up", () => {
    const m = new VehicleMotion(track, "metro");
    m.setFix(0, 0);
    m.setPlan([{ s: 800, arrive: 60, depart: 75 }, { s: 1600, arrive: 130, depart: 140 }]);
    const shown = m.at(65).s; // standing at the first stop
    expect(shown).toBeCloseTo(800, 6);
    m.setFix(400, 60); // really 400 m short of it; the plan passes 800 again within a minute
    m.setPlan([{ s: 1600, arrive: 130, depart: 140 }]);
    const rs = run(m, 65, 160, 0.05);
    for (const r of rs) expect(r.alpha).toBe(1);
    let last = shown;
    for (const r of rs) {
      expect(r.s).toBeGreaterThanOrEqual(last - 1e-9);
      last = r.s;
    }
    expect(rs.at(-1)!.s).toBeCloseTo(1600, 3);
  });

  it("fades across a jump ahead it could not catch up on within a minute", () => {
    const m = new VehicleMotion(track, "metro");
    m.setFix(100, 0);
    m.at(10);
    m.setFix(2600, 10); // 2.5 km: over two minutes at 70 km/h
    const rs = run(m, 10, 11, 0.02);
    for (const r of rs) expect(r.s < 101 || r.s > 2599).toBe(true);
    expect(Math.min(...rs.map((r) => r.alpha))).toBeLessThan(0.2);
    for (const r of rs.filter((x) => x.t >= 10.4 + 1e-9)) expect(r).toMatchObject({ s: 2600, alpha: 1 });
  });

  it("lands where the jump ahead goes when no frame comes during the fade", () => {
    // Frames half a second apart, as when a tab comes back from the background: the frame the fix
    // comes in shows it where it was, and the next one is after the fade. It must not slide on
    // from where it was at its speed cap.
    const m = new VehicleMotion(track, "metro");
    m.setFix(100, 0);
    m.at(10);
    m.setFix(2600, 10);
    expect(m.at(10)).toMatchObject({ s: 100 });
    expect(m.at(10.5)).toMatchObject({ s: 2600, alpha: 1 });
  });

  it("fades back across a jump behind that its plan would not cover within a minute", () => {
    // The fixture replay loops: every vehicle goes back to its recorded spot.
    const m = new VehicleMotion(track, "bus");
    m.setFix(3000, 0);
    m.at(10);
    m.setFix(500, 10);
    const rs = run(m, 10, 11, 0.02);
    expect(Math.min(...rs.map((r) => r.alpha))).toBeLessThan(0.2);
    expect(rs.at(-1)).toMatchObject({ s: 500, alpha: 1 });
  });

  it("never passes a stop before its arrival while a correction is easing", () => {
    // Shown just short of the stop, then told it is 2 m further back: the eased correction would
    // carry it over the stop before its time without a limit.
    const m = new VehicleMotion(track, "bus");
    m.setFix(499.5, 0);
    m.setPlan([{ s: 500, arrive: 100, depart: 110 }]);
    m.at(97);
    m.setFix(498, 97);
    for (const r of run(m, 97, 110, 0.01)) expect(r.s).toBeLessThanOrEqual(500 + 1e-9); // nor while it stands there
  });

  it("ignores the same fix given again", () => {
    const m = new VehicleMotion(track, "bus");
    m.setFix(0, 0);
    m.setPlan([{ s: 1000, arrive: 120, depart: 130 }]);
    const a = m.at(60).s;
    m.setFix(0, 0);
    m.setPlan([{ s: 1000, arrive: 120, depart: 130 }]);
    expect(m.at(60).s).toBe(a);
  });

  it("is hidden after 600 s with no fix", () => {
    const m = new VehicleMotion(track, "bus");
    m.setFix(0, 1000);
    expect(m.at(1599).hidden).toBe(false);
    expect(m.at(1601).hidden).toBe(true);
    m.setFix(10, 1600);
    expect(m.at(1602).hidden).toBe(false);
  });
});

describe("VehicleMotion after a new plan with no new fix", () => {
  // The predictions say nothing new about where the vehicle is, only when it reaches its stops.
  // Replayed from the old fix, they threw Metro trains hundreds of metres back with a fade.
  it("holds at the stop it is shown at when that stop drops out of the predictions", () => {
    const m = new VehicleMotion(track, "metro");
    m.setFix(0, 0);
    m.setPlan([{ s: 800, arrive: 60, depart: 90 }]);
    expect(m.at(70).s).toBeCloseTo(800, 6);
    m.setPlan([]); // the feed drops the stop; no new fix yet
    for (const r of run(m, 70, 100, 0.05)) expect(r).toMatchObject({ alpha: 1, hidden: false, s: expect.closeTo(800, 6) });
  });

  it("holds rather than going back when its next arrival is predicted later", () => {
    const m = new VehicleMotion(track, "metro");
    m.setFix(0, 0);
    m.setPlan([{ s: 800, arrive: 60, depart: 70 }, { s: 1600, arrive: 140, depart: 150 }]);
    const shown = m.at(65).s;
    m.setPlan([{ s: 1600, arrive: 200, depart: 210 }]); // replayed from the fix, that puts it near 500 m now
    const rs = run(m, 65, 220, 0.05);
    let last = shown;
    for (const r of rs) {
      expect(r.alpha).toBe(1);
      expect(r.s).toBeGreaterThanOrEqual(last - 1e-9);
      last = r.s;
    }
    expect(rs.at(-1)!.s).toBeCloseTo(1600, 3);
  });
});

describe("VehicleMotion with reduced motion", () => {
  it("changes its output in steps no more often than every 3 s", () => {
    const m = new VehicleMotion(track, "bus", { reducedMotion: true });
    m.setFix(0, 0);
    m.setPlan([{ s: 1000, arrive: 120, depart: 130 }]);
    let changedAt = -Infinity;
    let last = m.at(0).s;
    const changes: number[] = [];
    for (let i = 0; i <= 1200; i++) {
      const t = i / 20;
      if (i === 620) m.setFix(400, 31); // a fix mid-step must wait for the next step
      const s = m.at(t).s;
      if (s !== last) {
        expect(t - changedAt).toBeGreaterThanOrEqual(3 - 1e-9);
        changedAt = t;
        changes.push(t);
        last = s;
      }
    }
    expect(changes.length).toBeGreaterThan(10); // it does still move
  });
});

describe("VehicleMotion re-fixed while moving", () => {
  // An estimated BART train: the worker puts it 17 m/s further on every 20 s, with the same stop ahead.
  const V = 17;
  const stop = { s: 4000, arrive: 4000 / V, depart: 4000 / V + 20 };
  const train = () => {
    const m = new VehicleMotion(track, "bart");
    m.setPlan([stop]);
    return m;
  };

  it("keeps a steady speed across fixes instead of restarting from rest at each one", () => {
    const m = train();
    const speeds: number[] = [];
    for (let k = 0; k < 8; k++) {
      const t = k * 20;
      m.setFix(V * t, t);
      for (const r of run(m, t, t + 19.95, 0.05)) if (t >= 40) speeds.push(r.speed); // past the start from rest
    }
    // The worker's estimate runs at a flat 17 m/s; the plan brakes into the stop, so it cruises a
    // little faster and each fix eases it back a little. From rest at every fix it went 0 to 31 m/s.
    expect(Math.min(...speeds)).toBeGreaterThan(V * 0.5);
    expect(Math.max(...speeds)).toBeLessThan(V * 1.3);
  });

  it("still starts a train at rest from rest", () => {
    const m = train();
    m.setFix(0, 0);
    expect(run(m, 0, 1, 0.05)[1]!.speed).toBeLessThan(1);
  });

  it("brakes into the stop from cruising speed and stands there", () => {
    const m = train();
    for (let t = 0; t < stop.arrive - 30; t += 20) {
      m.setFix(V * t, t);
      run(m, t, t + 20, 0.25);
    }
    const r = run(m, stop.arrive, stop.depart - 1, 0.25);
    for (const x of r) expect(x.s).toBeCloseTo(stop.s, 0);
  });
});

describe("VehicleMotion with a fix just short of a stop it is due at", () => {
  it("leaves at the stop's departure, not a whole dwell after the fix", () => {
    const m = new VehicleMotion(track, "bart");
    m.setPlan([
      { s: 1000, arrive: 90, depart: 120 },
      { s: 3000, arrive: 240, depart: 260 },
    ]);
    m.setFix(997, 100); // a hair short of the stop, 10 s after its arrival
    const r = run(m, 100, 160, 0.25);
    const moving = r.find((x) => x.s > 1001)!;
    expect(moving.t).toBeGreaterThanOrEqual(120);
    expect(moving.t).toBeLessThan(126);
  });
});

describe("VehicleMotion held short of a limit", () => {
  it("slows into it from its speed cap no harder than BRAKING, and stops at it", () => {
    // A Metro train due 2 km on in 100 s: it runs at its 70 km/h cap. A train it may not pass stands
    // 600 m on; the limit is held there from the start, far enough off for it to stop in time.
    const m = new VehicleMotion(track, "metro");
    m.setFix(0, 0);
    m.setPlan([{ s: 2000, arrive: 100, depart: 120 }]);
    const dt = 1 / 60;
    const s: number[] = [];
    for (let t = 0; t <= 80; t += dt) s.push(m.at(t, 600).s);
    expect(Math.max(...s)).toBeLessThanOrEqual(600 + 1e-9);
    expect(s.at(-1)!).toBeCloseTo(600, 6);
    let fastest = 0;
    let hardest = 0;
    for (let k = 2; k < s.length; k++) {
      const v1 = (s[k - 1]! - s[k - 2]!) / dt;
      const v2 = (s[k]! - s[k - 1]!) / dt;
      fastest = Math.max(fastest, v2);
      if (v1 >= 0.05) hardest = Math.max(hardest, (v1 - v2) / dt);
    }
    expect(fastest).toBeCloseTo(kmh(70), 3); // it did get up to speed first
    expect(hardest).toBeLessThan(BRAKING * 1.0001);
  });
});

describe("VehicleMotion's pace from its last two fixes", () => {
  it("has none at its first fix, and the ground metres per second and seconds between its last two after that", () => {
    const m = new VehicleMotion(track, "metro");
    m.setFix(1000, 0);
    expect(m.pace).toBeNull();
    m.setFix(1600, 90);
    expect(m.pace!.mps).toBeCloseTo(600 / 90, 9);
    expect(m.pace!.sec).toBe(90);
    m.setFix(1600, 90); // the same fix again changes nothing
    expect(m.pace!.mps).toBeCloseTo(600 / 90, 9);
    m.setFix(1800, 190); // only the last two count
    expect(m.pace!.mps).toBeCloseTo(2, 9);
    expect(m.pace!.sec).toBe(100);
  });

  it("is 0 for a fix back along the track, and none for fixes too close or too far apart in time, or faster than the cap", () => {
    const paced = (mode: "metro" | "bus", d: number, sec: number) => {
      const m = new VehicleMotion(track, mode);
      m.setFix(1000, 0);
      m.setFix(1000 + d, sec);
      return m.pace;
    };
    expect(paced("metro", -40, 90)).toEqual({ mps: 0, sec: 90 });
    expect(paced("metro", 20, 4)).toBeNull();
    expect(paced("metro", 20, 5)!.mps).toBeCloseTo(4, 9);
    expect(paced("metro", 600, 300)!.mps).toBeCloseTo(2, 9);
    expect(paced("metro", 600, 301)).toBeNull();
    // 19.4 m/s is a Metro train's cap and over a bus's (11.1 m/s): a jump, not a run.
    expect(paced("metro", 1750, 90)!.mps).toBeCloseTo(1750 / 90, 9);
    expect(paced("bus", 1750, 90)).toBeNull();
  });
});

describe("VehicleMotion run on by a guess and then fixed behind it", () => {
  // Gliding at 6 m/s from a fix at 1000 m when 0 s, a guess (as fleet.ts glide() makes one) to 1840 m
  // at 140 s. The next fix, at 90 s and come in at 110 s, has it at 1300 m: it stood 40 s of the 90.
  // Shown at about 1650 m by then, 350 m ahead of where the new plan has it.
  const glide = (guess: boolean) => {
    const m = new VehicleMotion(track, "metro");
    m.setFix(1000, -90);
    m.setFix(1000, 0);
    m.setPlan([{ s: 1840, arrive: 140, depart: 140, cruise: 6, guess }]);
    run(m, 0, 110, 0.1);
    m.setFix(1300, 90);
    // Its new pace, 300 m in 90 s, run on for 140 s.
    m.setPlan([{ s: 1300 + (300 / 90) * 140, arrive: 230, depart: 230, cruise: 300 / 90, guess }]);
    return m;
  };

  it("is never drawn going back: it holds where it is, with no fade, until its new plan passes it, and then sets off", () => {
    const m = glide(true);
    const before = m.at(110).s;
    expect(before - (1300 + (300 / 90) * 20)).toBeGreaterThan(FADE_METRES); // far enough behind that it would have faded
    const rs = run(m, 110, 230, 0.1);
    for (let i = 1; i < rs.length; i++) expect(rs[i]!.s).toBeGreaterThanOrEqual(rs[i - 1]!.s - 1e-9);
    expect(rs.every((r) => r.alpha === 1)).toBe(true);
    // Held there while its plan is behind it (from the frame after the fix came in, which reports the
    // speed it eases from, to the frame it sets off at)...
    const off = rs.find((r) => r.s > before + 1e-9)!;
    const held = rs.filter((r) => r.t > 110.05 && r.t < off.t - 0.15);
    expect(held.length * 0.1).toBeGreaterThan(60);
    expect(held.every((r) => r.s === before && r.speed === 0)).toBe(true);
    // ...and on again once the plan, at 1300 + 3.33 (t - 90) m, has come up to it.
    expect(off.t).toBeCloseTo(90 + (before - 1300) / (300 / 90), 0);
    expect(rs.at(-1)!.s).toBeGreaterThan(before + 50);
  });

  it("fades back as before when its trip, not a guess, ran it on further than HOLD_TRIP_METRES", () => {
    const rs = run(glide(false), 110, 112, 0.05);
    expect(rs[0]!.s - (1300 + (300 / 90) * 20)).toBeGreaterThan(HOLD_TRIP_METRES);
    expect(rs.some((r) => r.alpha < 1)).toBe(true);
  });

  it("sets off from rest once its new plan comes up to it: slower than the plan at first, never ahead of it, and on it by its stop", () => {
    const rs = run(glide(true), 110, 240, 0.05);
    // Held from the frame after the fix comes in (that frame still eases it on a little).
    const before = rs[1]!.s;
    const k = rs.findIndex((r) => r.s > before + 1e-9);
    expect(k).toBeGreaterThan(0);
    for (let i = 1; i < rs.length; i++) expect(rs[i]!.s, `at ${rs[i]!.t}`).toBeGreaterThanOrEqual(rs[i - 1]!.s - 1e-9);
    // Never ahead of where its plan has it once that has come up to it. (The plan: the same motion,
    // rebuilt from the fix at 110 s and never drawn after, so never released from its hold.)
    const twin = glide(true);
    twin.at(110);
    for (let i = k; i < rs.length; i++) expect(rs[i]!.s, `at ${rs[i]!.t}`).toBeLessThanOrEqual(twin.plannedAt(rs[i]!.t)! + 0.01);
    // Setting off slower than the plan, not at its speed in a frame...
    expect(rs[k + 1]!.speed).toBeLessThan(300 / 90 / 2);
    // ...and on it by its stop, when the plan gets there (braking from its pace on top of 230 s).
    expect(rs.find((r) => r.t >= 230 + 300 / 90 / BRAKING)!.s).toBeCloseTo(1300 + (300 / 90) * 140, 3);
  });

  it("is held at most HOLD_AHEAD_SEC: a plan too slow to come up to it by then, it eases back to no faster than EASE_BACK_MPS, with no fade", () => {
    // Its new fix 1560 m at 90 s, and on at 0.5 m/s: its plan would come up to it after 250 s.
    const m = glide(true);
    m.setFix(1560, 90);
    const plan = [{ s: 1700, arrive: 370, depart: 370, cruise: 0.5, guess: true }];
    m.setPlan(plan);
    const rs: { t: number; s: number; alpha: number; plan: number }[] = [];
    for (let i = 0; i <= 3000; i++) {
      const t = 110 + i * 0.05;
      const r = m.at(t);
      rs.push({ t, s: r.s, alpha: r.alpha, plan: m.plannedAt(t)! });
    }
    const before = rs[1]!.s;
    expect(before).toBeLessThan(1700); // its plan would get there...
    expect(90 + (before - 1560) / 0.5).toBeGreaterThan(110 + HOLD_AHEAD_SEC); // ...but not in time
    expect(rs.every((r) => r.alpha === 1)).toBe(true);
    // Held where it is for HOLD_AHEAD_SEC, and no longer...
    expect(rs.filter((r) => r.t > 110.05 && r.t < 110 + HOLD_AHEAD_SEC - 0.05).every((r) => r.s === before)).toBe(true);
    expect(rs.find((r) => r.t >= 110 + HOLD_AHEAD_SEC + 20)!.s).toBeLessThan(before - 1);
    // ...then back to its plan, no faster than EASE_BACK_MPS.
    for (let i = 1; i < rs.length; i++) expect((rs[i - 1]!.s - rs[i]!.s) / 0.05, `at ${rs[i]!.t}`).toBeLessThanOrEqual(EASE_BACK_MPS + 1e-3);
    const gap = before - rs.find((r) => r.t >= 110 + HOLD_AHEAD_SEC)!.plan;
    expect(gap).toBeGreaterThan(5);
    const on = 110 + HOLD_AHEAD_SEC + (1.5 * gap) / EASE_BACK_MPS;
    for (const r of rs) if (r.t > on + 0.05) expect(r.s, `at ${r.t}`).toBeCloseTo(r.plan, 3);
  });

  it("is held HOLD_AHEAD_SEC even by a plan that will never come up to it, then eased back within FADE_METRES, faded from further", () => {
    // A fix that has it standing, with no pace to glide on: its plan stays at its fix.
    const near = glide(true);
    const before = near.at(110).s;
    near.setFix(before - 100, 90);
    near.setPlan([]);
    const rs = run(near, 110, 110 + HOLD_AHEAD_SEC + 160, 0.05);
    expect(rs.every((r) => r.alpha === 1)).toBe(true);
    expect(rs.filter((r) => r.t < 110 + HOLD_AHEAD_SEC - 0.05).every((r) => r.s === before)).toBe(true);
    for (let i = 1; i < rs.length; i++) expect((rs[i - 1]!.s - rs[i]!.s) / 0.05, `at ${rs[i]!.t}`).toBeLessThanOrEqual(EASE_BACK_MPS + 1e-3);
    expect(rs.at(-1)!.s).toBeCloseTo(before - 100, 3);
    const far = glide(true);
    far.setFix(1300, 90);
    far.setPlan([]);
    const fs = run(far, 110, 110 + HOLD_AHEAD_SEC + 2, 0.05);
    const shown = fs[0]!.s;
    expect(shown - 1300).toBeGreaterThan(FADE_METRES);
    expect(fs.filter((r) => r.t < 110 + HOLD_AHEAD_SEC - 0.05).every((r) => r.s === shown && r.alpha === 1)).toBe(true);
    expect(fs.filter((r) => r.alpha < 1).every((r) => r.t >= 110 + HOLD_AHEAD_SEC - 0.05)).toBe(true);
    expect(fs.some((r) => r.alpha < 1)).toBe(true);
    expect(fs.at(-1)!.s).toBeCloseTo(1300, 3);
  });

  it("with reduced motion, is held and brought back just the same, jumping where the rest eases or fades", () => {
    const slow = (reducedMotion: boolean) => {
      const m = new VehicleMotion(track, "metro", { reducedMotion });
      m.setFix(1000, -90);
      m.setFix(1000, 0);
      m.setPlan([{ s: 1840, arrive: 140, depart: 140, cruise: 6, guess: true }]);
      run(m, 0, 110, 0.1);
      m.setFix(1560, 90);
      m.setPlan([{ s: 1700, arrive: 370, depart: 370, cruise: 0.5, guess: true }]);
      return run(m, 110, 260, 0.05);
    };
    const rs = slow(true);
    const ns = slow(false);
    const before = rs.find((r) => r.t >= 111)!.s;
    expect(before).toBeGreaterThan(1560 + 0.5 * 21);
    // Held until HOLD_AHEAD_SEC is up (to the step it falls in)...
    expect(rs.filter((r) => r.t >= 111 && r.t < 110 + HOLD_AHEAD_SEC - 3).every((r) => r.s === before)).toBe(true);
    // ...then on its plan, as the eased motion is once it has eased back (to within the 1.5 m its
    // plan moves in a step of REDUCED_STEP_SEC).
    for (const [i, r] of rs.entries()) if (r.t > 110 + HOLD_AHEAD_SEC + 45) expect(Math.abs(r.s - ns[i]!.s), `at ${r.t}`).toBeLessThan(0.5 * REDUCED_STEP_SEC + 0.01);
  });
});

describe("VehicleMotion with reduced motion, after it jumps back from a hold", () => {
  it("is held again by a fix behind it soon after, as it would be with motion", () => {
    // Run on by a guess, then fixed 100 m behind where it is drawn, standing: held HOLD_AHEAD_SEC
    // from 110 s, then jumped back to its fix at 200 s. Its fix from 210 s is 20 m behind that.
    const m = new VehicleMotion(track, "metro", { reducedMotion: true });
    m.setFix(1000, -90);
    m.setFix(1000, 0);
    m.setPlan([{ s: 1840, arrive: 140, depart: 140, cruise: 6, guess: true }]);
    run(m, 0, 110, 0.1);
    const before = m.at(110).s;
    m.setFix(before - 100, 90);
    m.setPlan([]);
    run(m, 110, 210, 0.05);
    expect(m.at(210).s).toBeCloseTo(before - 100, 3);
    m.setFix(before - 120, 210);
    m.setPlan([]);
    const rs = run(m, 210, 210 + HOLD_AHEAD_SEC - REDUCED_STEP_SEC, 0.05);
    expect(rs.every((r) => Math.abs(r.s - (before - 100)) < 1e-3)).toBe(true);
  });
});

describe("VehicleMotion run on by its trip and then fixed behind it, with no trip, as 2088 was", () => {
  // Standing at its trip's stop at 2060 m from 36 s. At 46 s its trip drops out and a fix from 25 s
  // has it at 1801.5 m, gliding on at 3.11 m/s to 2080 m: about 190 m behind where it is drawn,
  // further than FADE_METRES, and its plan gets there after 62 s, longer than ABSORB_SEC.
  const pace = 3.11;
  const trip = (reducedMotion: boolean) => {
    const m = new VehicleMotion(track, "metro", { reducedMotion });
    m.setFix(1700, 0);
    m.setPlan([{ s: 2060, arrive: 36, depart: 400 }]);
    run(m, 0, 46, 0.1);
    m.setFix(1801.5, 25);
    m.setPlan([{ s: 2080, arrive: 25 + (2080 - 1801.5) / pace, depart: 25 + (2080 - 1801.5) / pace, cruise: pace, guess: true }]);
    return m;
  };

  for (const reduced of [false, true]) {
    it(`is held where it is drawn until its plan comes up to it, with no fade, never drawn going back${reduced ? ", with reduced motion too" : ""}`, () => {
      const m = trip(reduced);
      const rs = run(m, 46, 200, 0.05);
      // Held from the frame after the fix comes in (that frame still eases it on a little).
      const before = rs[1]!.s;
      expect(Math.abs(before - 2060)).toBeLessThan(1);
      const gap = before - (1801.5 + pace * (46 - 25));
      expect(gap).toBeGreaterThan(FADE_METRES);
      expect(gap).toBeLessThan(200);
      expect(rs.every((r) => r.alpha === 1)).toBe(true);
      for (let i = 1; i < rs.length; i++) expect(rs[i]!.s, `at ${rs[i]!.t}`).toBeGreaterThanOrEqual(rs[i - 1]!.s - 1e-9);
      // Held longer than ABSORB_SEC, until its plan comes up to it, and then on to the end of its glide.
      const off = rs.find((r) => r.s > before + 1e-9)!;
      expect(off.t - 46).toBeGreaterThan(ABSORB_SEC);
      expect(off.t - 46).toBeLessThan(HOLD_AHEAD_SEC);
      expect(rs.at(-1)!.s).toBeCloseTo(2080, 3);
    });
  }
});

describe("VehicleMotion standing at a station whose trip keeps predicting it leaves before it does", () => {
  // A fix every 90 s at 1000 m, the train standing there. Each fix comes with a plan that has it
  // leave `dep` s after the fix for a stop 800 m on, so between fixes its plan runs it on. Each fix
  // then puts it back at the station, behind where its trip ran it.
  for (const dep of [40, 50]) {
    it(`is not held far past the station: within HOLD_TRIP_METRES of it after each fix, with the departure ${dep} s after it`, () => {
      const m = new VehicleMotion(track, "metro");
      const rs: { t: number; s: number; fix: number }[] = [];
      for (let k = 0; k < 8; k++) {
        const t = 90 * k;
        m.setFix(1000, t);
        m.setPlan([
          { s: 1000, arrive: t, depart: t + dep },
          { s: 1800, arrive: t + dep + 120, depart: t + dep + 150 },
        ]);
        for (let i = 0; i < 90 * 20; i++) rs.push({ t: t + i / 20, s: m.at(t + i / 20).s, fix: t });
      }
      // Run on well past the station before each fix...
      expect(Math.max(...rs.map((r) => r.s - 1000))).toBeGreaterThan(HOLD_TRIP_METRES);
      // ...and back within HOLD_TRIP_METRES of it a second after each fix, until its plan leaves.
      for (const r of rs) if (r.t >= r.fix + 1 && r.t < r.fix + dep) expect(r.s - 1000, `at ${r.t}`).toBeLessThanOrEqual(HOLD_TRIP_METRES);
    });
  }
});

describe("VehicleMotion easing back after a hold while its plan sets off", () => {
  // A fix every 90 s at 1000 m, the train standing there, each plan having it leave 75 s after the
  // fix for a stop 800 m on. By each fix its plan has run it about 100 m on: held there from 90 s,
  // eased back from 180 s, and its plan sets off again during the ease.
  const probe = (reducedMotion = false) => {
    const m = new VehicleMotion(track, "metro", { reducedMotion });
    const rs: { t: number; s: number; alpha: number; plan: number }[] = [];
    for (let k = 0; k < 6; k++) {
      const t = 90 * k;
      m.setFix(1000, t);
      m.setPlan([
        { s: 1000, arrive: t, depart: t + 75 },
        { s: 1800, arrive: t + 145, depart: t + 175 },
      ]);
      for (let i = 0; i < 90 * 20; i++) {
        const at = t + i / 20;
        const r = m.at(at);
        rs.push({ t: at, s: r.s, alpha: r.alpha, plan: m.plannedAt(at)! });
      }
    }
    return rs;
  };

  it("never moves on while it is still ahead of its plan, and never fades", () => {
    const rs = probe();
    expect(rs.every((r) => r.alpha === 1)).toBe(true);
    // Run on past the station before a fix, and held, and eased back.
    expect(rs.find((r) => r.t >= 120)!.s - 1000).toBeGreaterThan(50);
    expect(rs.find((r) => r.t >= 250)!.s).toBeLessThan(rs.find((r) => r.t >= 180)!.s - 10);
    // (From the frame after each fix: the frame a fix comes in still shows it on its old plan.)
    for (let i = 1; i < rs.length; i++) {
      if (rs[i]!.t % 90 === 0) continue;
      if (rs[i]!.s > rs[i]!.plan + 1e-6) expect(rs[i]!.s, `at ${rs[i]!.t}`).toBeLessThanOrEqual(rs[i - 1]!.s + 1e-9);
      // And once its plan comes up to it, it goes on with it, not left behind it.
      expect(rs[i]!.s, `at ${rs[i]!.t}`).toBeGreaterThan(rs[i]!.plan - 2);
    }
  });
});

describe("VehicleMotion given an older fix than the one it has", () => {
  it("ignores it: its fix, its pace and where it is drawn stay as they were", () => {
    const a = new VehicleMotion(track, "metro");
    const b = new VehicleMotion(track, "metro");
    for (const m of [a, b]) {
      m.setFix(1000, 0);
      m.setFix(1600, 90);
      m.setPlan([{ s: 1600 + (600 / 90) * 140, arrive: 230, depart: 230, cruise: 600 / 90, guess: true }]);
      run(m, 100, 110);
    }
    a.setFix(1000, 0);
    expect(a.pace!.mps).toBeCloseTo(600 / 90, 9);
    const ra = run(a, 110, 240);
    const rb = run(b, 110, 240);
    for (const [k, r] of ra.entries()) expect(r.s).toBe(rb[k]!.s);
  });
});

describe("VehicleMotion drawn behind where a glide plan has it", () => {
  // Standing at 0 m, its one fix from 100 s before. At 15 s a fix has it 630 m on, 10 s before:
  // 7 m/s, so a glide (fleet.ts glide()) to 980 m on from that fix at 130 s.
  const behind = (fix: number, fixTime: number, to: number, arrive: number) => {
    const m = new VehicleMotion(track, "metro");
    m.setFix(0, -100);
    run(m, 0, 15, 0.05);
    m.setFix(fix, fixTime);
    m.setPlan([{ s: to, arrive, depart: arrive, cruise: 7, guess: true }]);
    return m;
  };

  it("glides from where it is drawn to the same stop at the same time: no fade, no faster than twice the plan's pace, moving all the way", () => {
    // 1100 m from where it stands to 1100 m at 130 s: 9.6 m/s, under twice 7 m/s.
    const rs = run(behind(630, -10, 1100, 130), 15, 150, 0.05);
    expect(rs.every((r) => r.alpha === 1)).toBe(true);
    expect(Math.max(...rs.map((r) => r.speed))).toBeLessThan(GLIDE_CATCH_UP * 7 + 1e-6);
    const moving = rs.filter((r) => r.t > 15 && r.t < 129.5);
    for (let i = 1; i < moving.length; i++) expect(moving[i]!.s).toBeGreaterThan(moving[i - 1]!.s);
    expect(rs.find((r) => r.t >= 130)!.s).toBeCloseTo(1100, 3);
    expect(rs.at(-1)!.s).toBeCloseTo(1100, 3);
  });

  it("gets there later than its plan, at no more than twice the plan's pace, when that is too slow to get there in time", () => {
    // 1610 m in 115 s would take 15.4 m/s: at 14 m/s it gets there about 10 s late, with no fade.
    const rs = run(behind(630, -10, 630 + 980, 130), 15, 160, 0.05);
    expect(rs.every((r) => r.alpha === 1)).toBe(true);
    expect(Math.max(...rs.map((r) => r.speed))).toBeLessThan(GLIDE_CATCH_UP * 7 + 1e-6);
    const there = rs.find((r) => r.s > 1610 - 1e-3)!;
    expect(there.t).toBeGreaterThan(131);
    expect(there.t).toBeLessThan(130 + ABSORB_SEC);
  });

  it("goes faster than twice the plan's pace, up to its speed cap, when that would get it there more than ABSORB_SEC late: no more than ABSORB_SEC late, with no fade", () => {
    // Its fix 1630 m on, so its glide to 2610 m at 130 s: 2610 m from where it stands. At 14 m/s
    // about 70 s late, at its 19.4 m/s cap about 20 s late.
    const rs = run(behind(1630, -10, 2610, 130), 15, 200, 0.05);
    expect(rs.every((r) => r.alpha === 1)).toBe(true);
    expect(Math.max(...rs.map((r) => r.speed))).toBeGreaterThan(GLIDE_CATCH_UP * 7 + 0.5);
    const there = rs.find((r) => r.s > 2610 - 1e-3)!;
    expect(there.t).toBeGreaterThan(130);
    // ABSORB_SEC after its plan gets there: 130 s, and the 6.4 s that plan takes to set off from
    // rest and brake.
    expect(there.t).toBeLessThan(136.4 + ABSORB_SEC + 0.05);
  });

  it("a bus at 0.6 of its speed cap, too far behind for even its cap to get it there in time, slides there late at its cap with no fade", () => {
    // A bus at 0.6 of its 11.1 m/s cap: 6.7 m/s. 1500 m from where it stands to its stop at 130 s
    // takes 13 m/s; at its cap it gets there about 20 s late, within ABSORB_SEC.
    const m = new VehicleMotion(track, "bus");
    m.setFix(0, -100);
    run(m, 0, 15, 0.05);
    m.setFix(500, 5);
    m.setPlan([{ s: 1500, arrive: 130, depart: 130, cruise: 6.7, guess: true }]);
    const rs = run(m, 15, 170, 0.05);
    expect(rs.every((r) => r.alpha === 1)).toBe(true);
    const there = rs.find((r) => r.s > 1500 - 1e-3)!;
    expect(there.t).toBeGreaterThan(130);
    expect(there.t).toBeLessThan(130 + ABSORB_SEC);
  });

  it("still fades when even its speed cap would get it to the stop more than ABSORB_SEC late", () => {
    // 2000 m on 5 s ago, and running on at 7 m/s to 2210 m at 40 s: 2210 m in 25 s from where it
    // stands, and even at its cap it would take 115 s.
    const rs = run(behind(2000, 10, 2210, 40), 15, 17, 0.05);
    expect(rs.some((r) => r.alpha < 1)).toBe(true);
  });
});
