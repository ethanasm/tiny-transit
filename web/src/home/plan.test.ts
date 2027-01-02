import type { Leg, Place, Trip } from "@tms/shared/city-planner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Host, type PlanView, laterFrom, planning } from "./plan";
import type { Screen } from "./screens";

vi.mock("./map", () => ({ NOTHING: {}, badgeOf: (line: string) => ({ text: line, bg: "#000", fg: "#fff" }) }));

/** 9:40 AM in San Francisco. */
const T = Date.UTC(2027, 0, 5, 17, 40) / 1000;
const home: Place = { name: "Haight", detail: "", x: 1, y: 1 }, work: Place = { name: "Embarcadero", detail: "", x: 90, y: 90 };
const ride = (line: string, from: string, to: string, start: number, more: Partial<Leg> = {}): Leg => ({
  kind: "ride", from, to, path: [], minutes: 5, metres: 900, line, mode: "metro", destination: "End", stops: 3, wait: 0, vehicleId: line, predicted: true,
  startAt: T + start, endAt: T + start + 300, ...more,
});
const trip = (...legs: Leg[]): Trip => ({ legs, minutes: 20, walking: 0, live: true });
const two = trip(ride("J", "Church", "Van Ness", 600, { later: [{ line: "J", vehicleId: "b", startAt: T + 1200, endAt: T + 1500, destination: "End", path: [], stops: 3, minutes: 5, metres: 900, calls: [], predicted: true }] }), ride("N", "Van Ness", "Embarcadero", 1300, { margin: 240 }));
/** The same lines, changing somewhere else. */
const elsewhere = trip(ride("J", "Church", "Powell", 600), ride("N", "Powell", "Embarcadero", 1300, { margin: 240 }));

let feed = true, ridden: { trip: Trip | null; next: string | null; direction: number | null }, rode: unknown[], vehicles: { id: string }[] = [];
let now: number, me: Place | undefined, lost: string | undefined, view: PlanView;
let asks: { args: unknown[]; answer: (trips: Trip[]) => void; fail: () => void }[];
let presses: Map<string, () => void>, dialog = "";
function host(): Host {
  const city = { ride: (...args: unknown[]) => { rode = args; return ridden; }, search: (q: string) => q === "work" ? [work] : [], working: () => ({ muni: true, bart: true }), routeKey: (t: Trip) => JSON.stringify(t.legs.map((l) => [l.line, l.from, l.to])) };
  return {
    city: city as unknown as Host["city"], network: { stops: [], routes: [], labels: [] },
    search: async () => ({ ask: (_lane: string, _kind: string, ...args: unknown[]) => new Promise((answer, no) => asks.push({ args, answer: answer as never, fail: () => no(new Error("broken")) })) }) as never,
    now: () => now, vehicles: () => vehicles as never, stale: () => undefined, answers: () => feed, me: () => me, lost: () => lost, locate() {},
    act: (id, press) => { presses.set(id, press); return `id="${id}"`; },
    view: () => view, go: (v) => { view = v; }, back() {}, chosen() {}, before: () => "trips", pop: (_title, body) => (dialog = body) as never, update() {}, remember() {},
    status: () => "STATUS", notices: () => "", hooks: { start() {} },
  };
}
const shown = (plans: ReturnType<typeof planning>) => (plans.screens[view.is] as Screen<PlanView>).html(view);
const settle = () => new Promise((done) => setTimeout(done));
beforeEach(() => {
  now = T;
  feed = true;
  vehicles = [];
  me = lost = undefined;
  asks = [];
  presses = new Map();
});
/** The open trip, as it was found at T. */
async function opened(from: Place | "here" = home) {
  view = { is: "trips", ask: { from, to: work } };
  const plans = planning(host());
  void plans.refresh();
  await settle();
  asks[0]!.answer([two]);
  await settle();
  shown(plans);
  presses.get("h-p-t-J-N")!();
  return plans;
}

describe("an open trip", () => {
  it("is live while it is asked for again, and no longer once the search has failed for a while", async () => {
    const plans = await opened();
    expect(shown(plans)).toMatch(/STATUS.*4 min to spare.*h-p-start/s);
    void plans.refresh();
    await settle();
    asks[1]!.fail();
    await settle();
    expect(shown(plans)).toContain("4 min to spare");
    now += 120;
    const html = shown(plans);
    expect(html).toMatch(/These times may be out of date. The trip search is offline.*~9:50.*Connection unconfirmed/s);
    expect(html).not.toMatch(/STATUS|h-p-start/);
    presses.get("h-p-leg-0")!();
    expect(dialog).toContain("After that: ~10:00 AM");
    void plans.refresh();
    await settle();
    asks[2]!.answer([two]);
    await settle();
    expect(shown(plans)).toMatch(/STATUS.*4 min to spare/s);
  });
  it("grows old when nobody knows where the rider is any more", async () => {
    me = home;
    const plans = await opened("here");
    [me, lost] = [undefined, "Location is off."];
    now += 120;
    await plans.refresh();
    expect(shown(plans)).toContain("These times may be out of date. Location is off.");
  });
  it("is unconfirmed at once after a while away, until the feed has answered", async () => {
    const plans = await opened();
    plans.forget();
    expect(shown(plans)).toMatch(/STATUS.*Connection unconfirmed/s);
    expect(shown(plans)).not.toContain("out of date");
  });
  it("isn't being checked any more once the search after a while away has failed, or can't be made", async () => {
    const plans = await opened();
    plans.forget();
    void plans.refresh();
    await settle();
    asks[1]!.fail();
    await settle();
    expect(shown(plans)).toContain("These times may be out of date. The trip search is offline.");
    expect(shown(plans)).not.toContain("STATUS");
  });
  it("isn't being checked without the rider's place either", async () => {
    me = home;
    const plans = await opened("here");
    plans.forget();
    [me, lost] = [undefined, "Location is off."];
    await plans.refresh();
    expect(shown(plans)).toContain("These times may be out of date. Location is off.");
    expect(shown(plans)).not.toContain("STATUS");
  });
  it("stays gone while the search fails", async () => {
    const plans = await opened();
    void plans.refresh();
    await settle();
    asks[1]!.answer([elsewhere]);
    await settle();
    void plans.refresh();
    await settle();
    asks[2]!.fail();
    await settle();
    expect(shown(plans)).toContain("can’t be made any more");
    expect(shown(plans)).not.toContain("h-p-start");
  });
  it("is only gone once it was asked for by name", async () => {
    view = { is: "trips", ask: { from: home, to: work } };
    const plans = planning(host());
    void plans.refresh();
    await settle();
    asks[0]!.answer([two]);
    await settle();
    shown(plans);
    // The list's next search is under way when the trip is opened, and finds a better change for its lines.
    void plans.refresh();
    await settle();
    presses.get("h-p-t-J-N")!();
    asks[1]!.answer([elsewhere]);
    await settle();
    expect(shown(plans)).not.toContain("can’t be made");
    expect(asks[2]!.args[6]).toMatchObject({ legs: [{ line: "J", to: "Van Ness" }, { line: "N", from: "Van Ness" }] });
    asks[2]!.answer([elsewhere]);
    await settle();
    expect(shown(plans)).toContain("can’t be made any more");
    expect(asks).toHaveLength(3);
  });
});

describe("a trip from a place that isn't known yet", () => {
  const begin = () => {
    view = { is: "plan", ask: { from: "here", to: work } };
    const plans = planning(host());
    plans.enter();
    expect(shown(plans)).toContain("Finding your location…");
    return plans;
  };
  it("is searched for when the place comes", () => {
    const plans = begin();
    me = home;
    plans.placed();
    expect(view.is).toBe("trips");
  });
  it("says so when it won't come", () => {
    const plans = begin();
    lost = "Location is off.";
    plans.placed();
    expect(shown(plans)).toContain("Location is off.");
    expect(view.is).toBe("plan");
  });
});

it("isn't searched for again at every report of a rider who is out of the city", async () => {
  me = home;
  const plans = await opened("here");
  [me, lost] = [undefined, "You’re outside San Francisco."];
  for (let i = 0; i < 5; i++) plans.placed();
  await settle();
  expect(asks).toHaveLength(1);
  me = home;
  plans.placed();
  await settle();
  expect(asks).toHaveLength(2);
});

it("offers the next half hour that is a quarter of an hour away", () => {
  expect([0, 300, 301].map((s) => laterFrom(T + s) - T)).toEqual([1200, 1200, 3000]);
});

describe("trips for a commute that prefers no transfers", () => {
  it("lists those first, and the rest in their order", async () => {
    view = { is: "trips", ask: { from: home, to: work, direct: true } };
    const plans = planning(host());
    void plans.refresh();
    await settle();
    asks[0]!.answer([two, trip(ride("7", "Haight", "Embarcadero", 700))]);
    await settle();
    expect(shown(plans)).toMatch(/h-p-t-7.*h-p-t-J-N/s);
  });
});

describe("the ride on one vehicle", () => {
  const on = trip(ride("N", "Powell", "Embarcadero", 60)), later = trip(ride("N", "Montgomery", "Embarcadero", 60));
  const begin = () => {
    vehicles = [{ id: "N" }];
    ridden = { trip: on, next: "Powell", direction: 1 };
    const plans = planning(host());
    plans.ride("N", work, "");
    return plans;
  };

  it("goes on from where the vehicle is, the same way, and the other trips do too", async () => {
    const plans = begin();
    expect(shown(plans)).toContain("From Powell");
    ridden = { trip: later, next: "Montgomery", direction: 1 };
    await plans.refresh();
    expect(rode[3]).toBe(1);
    expect(shown(plans)).toContain("From Montgomery");
    presses.get("h-p-others")!();
    expect(view).toMatchObject({ is: "trips", ask: { from: { name: "Montgomery" } } });
  });

  it("ends when the vehicle has turned round, and doesn't come back", async () => {
    const plans = begin();
    ridden = { trip: null, next: "", direction: null };
    await plans.refresh();
    expect(shown(plans)).toContain("can’t be made any more");
    ridden = { trip: on, next: "Powell", direction: 0 };
    await plans.refresh();
    expect(shown(plans)).toContain("can’t be made any more");
  });

  it("waits for a vehicle that stops reporting, and gives up after a while", async () => {
    const plans = begin();
    vehicles = [];
    now = T + 100;
    await plans.refresh();
    expect(shown(plans)).toContain("This vehicle isn’t reporting.");
    now = T + 500;
    await plans.refresh();
    expect(shown(plans)).toContain("can’t be made any more");
  });

  it("says nothing of the vehicle while there is no feed", async () => {
    const plans = begin(), again = planning(host());
    vehicles = [];
    feed = false;
    now = T + 1000;
    await plans.refresh();
    expect(shown(plans)).toContain("Live departures are unavailable right now.");
    expect(shown(plans)).not.toContain("can’t be made");
    await again.refresh();
    expect(shown(again)).toContain("Live departures are unavailable right now.");
    feed = true;
    await again.refresh();
    expect(shown(again)).toContain("That vehicle can no longer take you there.");
  });

  it("doesn't count the time without a feed towards giving up", async () => {
    const plans = begin();
    vehicles = [];
    await plans.refresh();
    feed = false;
    now = T + 400;
    await plans.refresh();
    feed = true;
    await plans.refresh();
    expect(shown(plans)).toContain("This vehicle isn’t reporting.");
  });

  it("keeps an ended ride apart from a trip on the same line that was looked at since", async () => {
    const plans = begin(), rode = view;
    ridden = { trip: null, next: "", direction: null };
    await plans.refresh();
    expect(shown(plans)).toContain("can’t be made any more");
    view = { ...view, on: undefined } as PlanView;
    expect(shown(plans)).not.toContain("can’t be made any more");
    view = rode;
    expect(shown(plans)).toContain("can’t be made any more");
  });
});
