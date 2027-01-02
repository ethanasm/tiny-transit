import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CommuteEnd, CommuteNow, Leg, Place } from "@tms/shared/city-planner";
import { MOST_COMMUTES } from "../../../shared/src/commutes";
import { COMMUTES_KEY } from "../ui/account-key";
import { loadCommutes } from "../ui/commutes";
import { Commutes, type Host, linesOf, timesOf } from "./commutes";

vi.mock("./map", () => ({ NOTHING: {} }));

// 9:41 AM in San Francisco.
const now = Date.parse("2027-01-04T09:41:00-08:00") / 1000;
type Going = Extract<CommuteNow, { state: "trip" }>;
const ride = (line: string, over: Partial<Leg> = {}) => ({ kind: "ride", line, startAt: now + 240, ...over }) as Leg;
const walk = { kind: "walk", line: "" } as Leg;
const going = (legs: Leg[], over: Partial<Going> = {}) =>
  ({ state: "trip", commute: {}, trip: { legs }, arriveAt: now + 36 * 60, confidence: { leave: "live", arrive: "live" }, updated: now - 16, ...over }) as Going;

describe("a saved commute on Home", () => {
  it("names the lines, or the walk", () => {
    expect(linesOf(going([walk, ride("22"), walk, ride("Yellow"), walk]).trip)).toBe("22 → Yellow");
    expect(linesOf(going([walk]).trip)).toBe("Walk");
  });

  it("says when to board and arrive, each no surer than it is", () => {
    expect(timesOf(going([walk, ride("22")]), now)).toBe("Board 9:45 · Arrive 10:17 · 16s ago");
    expect(timesOf(going([ride("22")], { confidence: { leave: "live", arrive: "estimated" }, updated: now - 130 }), now)).toBe("Board 9:45 · Arrive ~10:17 · 2 min ago");
    expect(timesOf(going([ride("Yellow")], { confidence: { leave: "estimated", arrive: "guess" } }), now)).toBe("Board ~9:45 · Arrive ~10:17 · 16s ago");
    expect(timesOf(going([ride("7", { scheduled: true })], { confidence: { leave: "estimated", arrive: "estimated" }, updated: undefined }), now)).toBe("Board 9:45 scheduled · Arrive ~10:17");
    expect(timesOf(going([walk], { confidence: undefined, updated: undefined }), now)).toBe("Arrive 10:17");
  });

  it("says so when it is for later in the day", () => {
    const commute = { after: 17 * 60 + 30 } as Going["commute"], startAt = now + 8 * 3600, arriveAt = startAt + 900;
    expect(timesOf(going([ride("22", { startAt, scheduled: true })], { commute, arriveAt, confidence: { leave: "estimated", arrive: "estimated" } }), now))
      .toBe("After 5:30 PM · Board 5:41 scheduled · Arrive ~5:56");
    expect(timesOf(going([ride("N", { startAt })], { commute, arriveAt, confidence: { leave: "guess", arrive: "guess" } }), now)).toBe("After 5:30 PM · Arrive ~5:56");
  });

  it("never gives a boarding time for a vehicle that nobody sees, or one that has gone", () => {
    expect(timesOf(going([ride("N")], { confidence: { leave: "guess", arrive: "guess" } }), now)).toBe("No vehicle in sight yet · Arrive ~10:17");
    expect(timesOf(going([ride("22")]), now + 241)).toBeUndefined();
  });
});

describe("saving a commute", () => {
  const here: Place = { name: "My location", detail: "", x: 700, y: 500 };
  function page({ full = false, broken = false } = {}) {
    const kept = new Map<string, string>(), opened: unknown[] = [];
    const city = { commuteEnd: (p: Place) => p.name === "My location" ? "here" : end(p.name, p.x), commutePlace: (e: CommuteEnd) => ({ name: e.name, detail: e.detail, x: 0, y: 0 }), working: () => ({ muni: true, bart: true }) };
    const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { if (broken) throw new Error("no room"); kept.set(k, v); } };
    if (full) kept.set(COMMUTES_KEY, JSON.stringify(Array.from({ length: MOST_COMMUTES }, (_, i) => ({ id: `${i}`, name: "Work", from: "here", to: end("Embarcadero", 1), avoid: [] }))));
    const host = { city, store, now: () => now, search: async () => ({ ask: async () => ({ state: "none" }) }), feed: () => ({ vehicles: [], down: false }), here: () => "off", act: (id: string) => `id="${id}"`, render: () => {}, back: () => {}, before: () => "trip", leave: () => opened.push("list"), open: (v: unknown) => opened.push(v), pop: (t: string) => opened.push(t) };
    const commutes = new Commutes(host as unknown as Host);
    return { commutes, opened, form: () => commutes.screens.commute.html({ is: "commute" }), list: () => loadCommutes(store as unknown as Storage) };
  }
  const end = (name: string, x: number): CommuteEnd => ({ name, detail: "Station", lat: 37.76 + x / 1000, lon: -122.43 });
  const place = (name: string, x: number): Place => ({ name, detail: "Station", x, y: 0 });
  beforeAll(() => { vi.stubGlobal("addEventListener", () => {}); });
  afterAll(() => { vi.unstubAllGlobals(); });

  it("starts from the trip: where it goes, whether it changes and when it was to leave", () => {
    const { commutes, opened, form, list } = page();
    commutes.save({ from: place("Castro", 1), to: place("Embarcadero", 20), after: now + 19 * 60 }, going([walk, ride("N"), walk]).trip, "save");
    expect(opened).toEqual([{ is: "commute" }]);
    expect(form()).toMatch(/value="Embarcadero".*Castro.*Reverse direction.*id="h-direct" checked.*Leave after 10:00 AM.*id="h-later" checked/s);
    commutes.typed({ id: "h-name", value: " Work " } as HTMLInputElement);
    commutes.keep();
    expect(list()).toMatchObject([{ name: "Work", from: { name: "Castro" }, to: { name: "Embarcadero" }, direct: true, after: 600 }]);
    expect(opened.at(-1)).toBe("list");
  });

  it("keeps the rider's place as a word, with no way back from it", () => {
    const { commutes, form, list } = page();
    commutes.save({ from: here, to: place("Embarcadero", 20) }, going([ride("22"), ride("Yellow")]).trip, "save");
    expect(form()).toContain("My location");
    expect(form()).not.toMatch(/Reverse direction|id="h-direct" checked|id="h-later" checked/);
    commutes.keep();
    expect(list()).toMatchObject([{ from: "here" }]);
    expect(list()[0]).not.toHaveProperty("after");
  });

  it("needs a place to end at, and a time if it has one", () => {
    const { commutes, opened, form, list } = page();
    commutes.save({ from: place("Castro", 1), to: "here" }, undefined, "save");
    expect(opened).toEqual(["Choose where it goes"]);
    commutes.save({ from: "here", to: place("Embarcadero", 20), direct: true }, undefined, "save");
    expect(form()).toMatch(/id="h-direct" checked/);
    commutes.save({ from: "here", to: place("Embarcadero", 20), after: now + 19 * 60 }, undefined, "save");
    commutes.typed({ id: "h-after", value: "" } as HTMLInputElement);
    commutes.keep();
    expect(form()).toContain("Choose a time to leave after");
    expect(list()).toEqual([]);
    // Drawn anew, the field is as empty as the form takes it to be.
    expect(form()).toMatch(/id="h-after"(?![^>]*value=)/);
    commutes.typed({ id: "h-after", value: "17:30" } as HTMLInputElement);
    commutes.keep();
    expect(list()).toMatchObject([{ after: 1050 }]);
  });

  it("says why it wasn't saved, and keeps the form", () => {
    const same = page(), full = page({ full: true }), broken = page({ broken: true });
    for (const { commutes } of [full, broken]) commutes.save({ from: "here", to: place("Embarcadero", 20) }, undefined, "save");
    same.commutes.save({ from: place("Castro", 1), to: place("Market & Castro", 1.1) }, undefined, "save");
    for (const [{ commutes, form, opened }, why] of [[same, "starts and ends at the same place"], [full, "Delete one"], [broken, "didn’t keep it"]] as const) {
      commutes.keep();
      expect(form()).toMatch(new RegExp(`role="alert">[^<]*${why}`));
      expect(opened).not.toContain("list");
    }
  });
});
