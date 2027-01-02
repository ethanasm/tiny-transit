import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Vehicle, follow, setBuses } from "@tms/shared/city-planner";
import type { Fix, Network } from "../map/sf";
import { ACTIVE_TRIP_KEY } from "../ui/account-key";
import type { Active } from "./ride";
import { type Host, rideScreen } from "./ride-screen";
import { Fresh } from "./times";

vi.mock("./map", () => ({ NOTHING: { routes: [], oneWay: false, vehicles: [] } }));
const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const recording = read("../../public/demo/sf.json"), buses = read("../../public/sf/bus.json").routes, network: Network = read("../../public/sf/rail.json");
const recorded: Active = read("../../e2e/active-trip.json");
const T = recording.recordedAt + 5;
const [frame] = recording.frames, bus = recorded.trip.legs[1]!;
const feed: Vehicle[] = [...frame.changed, ...frame.upcoming.map((t: object) => ({ ...t, x: 0, y: 0, angle: 0 }))];

beforeAll(() => setBuses(buses));

/** One browser, whose tabs hear of what the others keep, as the real ones do. */
function browser(kept?: string) {
  const values = new Map<string, string>(kept === undefined ? [] : [[ACTIVE_TRIP_KEY, kept]]), tabs: { heard: ((e: object) => void)[] }[] = [], waiting: (() => void)[] = [];
  let writes = 0;
  const open = (more: Partial<ReturnType<Host["known"]>> = {}) => {
    const tab: { heard: ((e: object) => void)[] } = { heard: [] };
    tabs.push(tab);
    const tell = () => {
      writes++;
      for (const t of tabs) if (t !== tab) waiting.push(() => { for (const h of t.heard) h({ key: ACTIVE_TRIP_KEY }); });
    };
    const store = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); tell(); }, removeItem: (k: string) => { if (values.delete(k)) tell(); } } as unknown as Storage;
    const presses = new Map<string, () => void>(), asked: { title: string; then: () => void; dropped: boolean }[] = [], went: object[] = [], focused: string[] = [];
    const known = { vehicles: feed, fixes: feed as unknown as Fix[], buses, now: T, here: undefined, checking: false, answers: true, ready: true, fresh: () => true,
      times: new Fresh(feed as unknown as Fix[], T, T), ...more };
    vi.stubGlobal("addEventListener", (_: string, hear: (e: object) => void) => tab.heard.push(hear));
    const ride = rideScreen({ store, network, follow, known: () => known, badge: (l) => l.line, ago: (s) => `${s}s ago`, update() {}, back() {}, reconnect() {},
      act: (id, press) => { presses.set(id, press); return `id="${id}"`; }, go: (view) => void went.push(view), leave: (view) => void went.push(view),
      focus: (_, id) => void focused.push(id), confirm: (title, _b, _p, then) => { const it = { title, then, dropped: false }; asked.push(it); return () => { it.dropped = true; }; } });
    const show = () => { presses.clear(); return ride.screens.ride.html({ is: "ride" }); };
    return { ride, store, known, asked, went, focused, show, press: (id: string) => presses.get(id)!() };
  };
  /** Delivers what the tabs have to hear, and what follows from that, up to a limit. */
  const settle = () => { for (let i = 0; i < 50 && waiting.length; i++) waiting.shift()!(); return waiting.length; };
  return { values, open, settle, get writes() { return writes; } };
}
const kept = (active: Partial<Active> = {}) => JSON.stringify({ ...recorded, ...active });
/** The rider's own 22 later by this many seconds. */
const late = (by: number) => feed.map((v) => v.id === bus.vehicleId ? { ...v, due: v.due!.map((n, i) => i === 2 ? n! + by : n) } : v);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("starting a trip", () => {
  const { trip, ask } = recorded;
  it("keeps it and opens it", () => {
    const b = browser(), tab = b.open();
    tab.ride.start(trip, ask, "h-start");
    expect(tab.asked).toEqual([]);
    expect(tab.went).toEqual([{ is: "ride" }]);
    expect(JSON.parse(b.values.get(ACTIVE_TRIP_KEY)!).ask).toEqual(ask);
  });
  it("asks before it takes the place of another, whose link ends with it", () => {
    const b = browser(kept()), tab = b.open(), ended = vi.fn();
    tab.ride.onLegEnd(ended);
    tab.ride.start(trip, ask, "h-start");
    expect(tab.asked[0]!.title).toBe("Replace active trip?");
    expect(tab.ride.active!.id).toBe(recorded.id);
    expect(ended).not.toHaveBeenCalled();
    tab.asked[0]!.then();
    expect(tab.ride.active!.id).not.toBe(recorded.id);
    expect(ended).toHaveBeenCalledOnce();
  });
});

describe("taking back a step", () => {
  it("leaves a trip that another tab has put in its place, or ended, as it is", () => {
    for (const other of [kept({ id: "other" }), undefined]) {
      const b = browser(kept({ step: 1, on: true })), tab = b.open({ now: bus.startAt! - 60 });
      tab.show();
      if (other) b.values.set(ACTIVE_TRIP_KEY, other);
      else b.values.delete(ACTIVE_TRIP_KEY);
      vi.advanceTimersByTime(1000);
      tab.press("h-undo");
      expect(b.values.get(ACTIVE_TRIP_KEY)).toBe(other);
    }
  });
});

describe("a question about a trip that another tab replaces", () => {
  const { trip, ask } = recorded;
  const other = JSON.stringify({ ...recorded, id: "other" });
  const two = (title: string) => {
    const b = browser(kept()), first = b.open(), second = b.open();
    first.show();
    if (title === "Stop tracking?") first.press("h-stop-trip");
    else first.ride.start(trip, ask, "h-start");
    expect(first.asked.map((a) => a.title)).toEqual([title]);
    return { b, first, second };
  };
  for (const title of ["Stop tracking?", "Replace active trip?"]) {
    it(`goes, and can't end the new one (${title})`, () => {
      const { b, first, second } = two(title), legs = vi.fn();
      second.store.setItem(ACTIVE_TRIP_KEY, other);
      b.settle();
      expect(first.asked[0]!.dropped).toBe(true);
      first.ride.onLegEnd(legs);
      first.asked[0]!.then();
      expect(JSON.parse(b.values.get(ACTIVE_TRIP_KEY)!).id).toBe("other");
      expect(first.ride.active!.id).toBe("other");
      expect(legs).not.toHaveBeenCalled();
    });
    it(`can't end the new one before this tab has heard of it either (${title})`, () => {
      const { b, first, second } = two(title);
      second.store.setItem(ACTIVE_TRIP_KEY, other);
      first.asked[0]!.then();
      expect(JSON.parse(b.values.get(ACTIVE_TRIP_KEY)!).id).toBe("other");
      expect(first.ride.active!.id).toBe("other");
    });
    it(`stays while the same trip goes on in the other tab (${title})`, () => {
      const { b, first, second } = two(title);
      second.show();
      second.press("h-onward");
      b.settle();
      expect(first.asked[0]!.dropped).toBe(false);
      first.asked[0]!.then();
      expect(first.ride.active?.id).not.toBe(recorded.id);
    });
  }
  it("is asked again about the new one, to a rider who still wants theirs", () => {
    const { b, first, second } = two("Replace active trip?");
    second.store.setItem(ACTIVE_TRIP_KEY, other);
    first.asked[0]!.then();
    expect(first.asked).toHaveLength(2);
    first.asked[1]!.then();
    expect(JSON.parse(b.values.get(ACTIVE_TRIP_KEY)!).id).toBe(first.ride.active!.id);
    expect(["other", recorded.id]).not.toContain(first.ride.active!.id);
  });
  it("leaves a trip alone that started elsewhere as this page was still on the old one", () => {
    const b = browser(kept()), first = b.open(), second = b.open();
    first.show();
    second.store.setItem(ACTIVE_TRIP_KEY, other);
    first.press("h-onward");
    expect(JSON.parse(b.values.get(ACTIVE_TRIP_KEY)!).id).toBe("other");
    expect(first.ride.active!.step).toBe(recorded.step);
  });
  for (const title of ["Stop tracking?", "Replace active trip?"]) {
    it(`can't end it from a trip that the browser didn't keep either (${title})`, () => {
      const b = browser(), first = b.open(), second = b.open(), { setItem } = first.store;
      first.store.setItem = () => { throw new Error("full"); };
      first.ride.start(trip, ask, "h-start");
      first.store.setItem = setItem;
      first.show();
      if (title === "Stop tracking?") first.press("h-stop-trip");
      else first.ride.start(trip, ask, "h-start");
      second.store.setItem(ACTIVE_TRIP_KEY, other);
      first.asked[0]!.then();
      expect(first.ride.active!.id).toBe("other");
      expect(JSON.parse(b.values.get(ACTIVE_TRIP_KEY)!).id).toBe("other");
    });
  }
  it("isn't moved to the old one's next departure", () => {
    const b = browser(kept({ step: 1, on: true })), first = b.open({ vehicles: late(480) }), second = b.open();
    first.ride.follow();
    b.settle();
    expect(first.ride.screens.change.html({ is: "change", of: "connection", next: true })).toContain("h-use");
    second.store.setItem(ACTIVE_TRIP_KEY, other);
    first.press("h-use");
    expect(first.ride.active!.id).toBe("other");
    expect(b.values.get(ACTIVE_TRIP_KEY)).toBe(other);
  });
  it("asks here about one that started elsewhere just now", () => {
    const b = browser(), first = b.open(), second = b.open();
    second.store.setItem(ACTIVE_TRIP_KEY, other);
    first.ride.start(trip, ask, "h-start");
    expect(first.asked.map((a) => a.title)).toEqual(["Replace active trip?"]);
  });
  it("still stops a trip that the browser can't keep", () => {
    const b = browser(), tab = b.open();
    tab.store.setItem = () => { throw new Error("full"); };
    tab.ride.start(trip, ask, "h-start");
    tab.show();
    tab.press("h-stop-trip");
    tab.asked[0]!.then();
    expect(tab.ride.active).toBeUndefined();
  });
});

describe("the leg that a link is for", () => {
  it("ends with the ride, and not before", () => {
    const tab = browser(kept({ step: 1 })).open(), ended = vi.fn();
    tab.ride.onLegEnd(ended);
    const first = tab.ride.legId;
    expect(tab.ride.leg()).toMatchObject({ vehicle: bus.vehicleId, line: "22" });
    tab.show();
    tab.press("h-onward");
    tab.ride.follow();
    expect(ended).not.toHaveBeenCalled();
    tab.show();
    vi.advanceTimersByTime(600);
    tab.press("h-onward");
    expect(ended).toHaveBeenCalledExactlyOnceWith(first);
    expect(tab.ride.legId).not.toBe(first);
    expect(tab.ride.leg()).toMatchObject({ line: "Green" });
  });
});

describe("two tabs", () => {
  it("don't go on answering each other, though their reports differ", () => {
    const b = browser(kept({ step: 1, on: true })), one = b.open(), two = b.open({ vehicles: late(60), now: T + 2 });
    one.ride.follow();
    two.ride.follow();
    expect(b.settle()).toBe(0);
    expect(b.writes).toBe(2);
  });
  it("don't bring back a trip that one of them has stopped, or that sign-out has cleared", () => {
    for (const how of ["stop", "clear"] as const) {
      const b = browser(kept()), one = b.open(), two = b.open();
      if (how === "stop") {
        one.show();
        one.press("h-stop-trip");
        one.asked[0]!.then();
      } else b.values.delete(ACTIVE_TRIP_KEY);
      // A report comes before the other tab has heard of it.
      two.ride.follow();
      b.settle();
      expect(b.values.size).toBe(0);
      expect(two.ride.active).toBeUndefined();
    }
  });
});

it("takes another tab's press before a report of its own is kept", () => {
  const b = browser(kept({ step: 1 })), one = b.open(), two = b.open();
  one.show();
  one.press("h-onward");
  // Before it has heard of that.
  two.ride.follow();
  expect(two.ride.active).toMatchObject({ step: 1, on: true });
  expect(JSON.parse(b.values.get(ACTIVE_TRIP_KEY)!).on).toBe(true);
});

it("keeps the last known change while the reports are lost, and never says that all is well", () => {
  const tab = browser(kept({ step: 1, on: true })).open({ vehicles: late(480) });
  const view = (next = false) => tab.ride.screens.change.html({ is: "change", of: "connection", next });
  tab.ride.follow();
  expect(view()).toContain("Connection missed");
  tab.known.fresh = () => false;
  tab.ride.follow();
  expect(view()).toContain("Connection missed");
  expect(tab.ride.screens.change.html({ is: "change", of: "own", next: false })).toContain("Using saved times");
});

describe("without reports, a change that was on offer", () => {
  const row = (html: string) => ["h-own", "h-change"].filter((id) => html.includes(`id="${id}"`));
  it("goes once the rider is aboard the connection that it was for", () => {
    const tab = browser(kept({ step: 1, on: true })).open({ vehicles: late(480) });
    tab.ride.follow();
    tab.known.fresh = () => false;
    tab.ride.follow();
    for (const [step, on, rows] of [[1, true, ["h-change"]], [2, false, ["h-change"]], [3, true, []]] as const) {
      while (tab.ride.active!.step < step || tab.ride.active!.on !== on) {
        tab.show();
        vi.advanceTimersByTime(3000);
        tab.press("h-onward");
      }
      expect(row(tab.show())).toEqual(rows);
    }
    expect(tab.ride.screens.change.html({ is: "change", of: "connection", next: true })).not.toContain("h-use");
  });
  it("goes once the rider has done with their own bus", () => {
    const now = bus.startAt! + 40, tab = browser(kept({ step: 1 })).open({ now, vehicles: feed.map((v) => ({ ...v, time: now })) });
    tab.ride.follow();
    expect(row(tab.show())).toContain("h-own");
    tab.known.fresh = () => false;
    tab.ride.follow();
    expect(row(tab.show())).toContain("h-own");
    vi.advanceTimersByTime(3000);
    tab.press("h-onward");
    expect(row(tab.show())).not.toContain("h-own");
  });
  it("goes once the other one has left as well", () => {
    const tab = browser(kept({ step: 1, on: true })).open({ vehicles: late(480) });
    tab.ride.follow();
    tab.known.fresh = () => false;
    tab.ride.follow();
    tab.show();
    const other = /New arrival/.test(tab.show()) && tab.ride.screens.change.html({ is: "change", of: "connection", next: true });
    expect(other).toContain("h-use");
    tab.known.now = T + 7200;
    expect(row(tab.show())).toEqual([]);
    expect(tab.ride.screens.change.html({ is: "change", of: "connection", next: true })).not.toContain("h-use");
  });
  it("goes once it is taken", () => {
    const tab = browser(kept({ step: 1, on: true })).open({ vehicles: late(480) });
    tab.ride.follow();
    tab.known.fresh = () => false;
    tab.ride.follow();
    tab.ride.screens.change.html({ is: "change", of: "connection", next: true });
    tab.press("h-use");
    expect(row(tab.show())).toEqual([]);
  });
});

it("ends again what a busy tab puts back after it was stopped", () => {
  const b = browser(kept()), one = b.open(), two = b.open();
  one.show();
  one.press("h-stop-trip");
  one.asked[0]!.then();
  // That one had read it just before.
  two.store.setItem(ACTIVE_TRIP_KEY, kept());
  b.settle();
  expect(b.values.size).toBe(0);
  expect(two.ride.active).toBeUndefined();
});

it("goes on in a browser that keeps nothing", () => {
  const b = browser(), tab = b.open();
  b.values.set = () => { throw new Error("full"); };
  tab.ride.start(recorded.trip, recorded.ask, "h-start");
  tab.ride.follow();
  expect(tab.ride.active).toBeDefined();
});

it("removes a trip that can't be read, which has the rider's places all the same", () => {
  const b = browser(kept({ step: 9 }));
  b.open();
  expect(b.values.size).toBe(0);
});

describe("the button", () => {
  const opens = () => {
    const tab = browser(kept({ step: 1 })).open({ vehicles: [], now: bus.startAt! + 18, times: new Fresh(feed as unknown as Fix[], T, T) });
    expect(tab.show()).toContain("I’m on board");
    tab.known.now = bus.startAt! + 22;
    return tab;
  };
  it("means what it said when it was drawn", () => {
    const tab = opens();
    tab.press("h-onward");
    expect(tab.ride.active).toMatchObject({ step: 1, on: true });
  });
  it("still means that for a moment after the clock has changed it", () => {
    const tab = opens();
    expect(tab.show()).toContain("At my stop");
    vi.advanceTimersByTime(500);
    tab.press("h-onward");
    expect(tab.ride.active).toMatchObject({ step: 1, on: true });
    // A double tap is one press.
    tab.show();
    tab.press("h-onward");
    expect(tab.ride.active!.step).toBe(1);
    vi.advanceTimersByTime(600);
    tab.press("h-onward");
    expect(tab.ride.active!.step).toBe(2);
  });
});

it("waits for the bus lines and the timetable before it touches a trip by bus", () => {
  const b = browser(kept()), tab = b.open({ ready: false, vehicles: [] });
  tab.ride.follow();
  expect(b.values.get(ACTIVE_TRIP_KEY)).toBe(kept());
});

it("says how asking for live times again went, and asks once at a time", () => {
  const tab = browser(kept({ step: 1, on: true })).open({ fresh: () => false });
  tab.ride.follow();
  tab.show();
  tab.press("h-reconnect");
  expect(tab.show()).toMatch(/Reconnecting….*aria-disabled="true"/s);
  tab.ride.follow();
  expect(tab.show()).toContain("Still no live times.");
  expect(tab.focused).toEqual([]);
  tab.press("h-reconnect");
  tab.known.fresh = () => true;
  tab.ride.follow();
  expect(tab.focused).toEqual(["h-onward"]);
  expect(tab.show()).not.toContain("h-reconnect");
});

describe("a ride that an agency has called off", () => {
  const train = recorded.trip.legs[3]!, other = (id: string) => (leg: { vehicleId: string }) => leg.vehicleId === id ? "off" as const : "runs" as const;
  const gone = { vehicles: feed.filter((v) => v.id !== train.vehicleId), said: other(train.vehicleId) };
  const change = (tab: ReturnType<ReturnType<typeof browser>["open"]>, of: "own" | "connection", next = false) => tab.ride.screens.change.html({ is: "change", of, next });
  it("warns of the connection, promises no arrival and asks before it changes", () => {
    const b = browser(kept({ step: 1, on: true })), tab = b.open(gone);
    tab.ride.follow();
    const html = tab.show();
    expect(html).toMatch(/h-fact warn.*Get off at 16th St &amp; Mission St.*Connecting 8:52 AM train canceled.*Arrival depends on your connection/s);
    expect(html).not.toContain("Arrive about");
    expect(html).toMatch(/Check my connection<small>Next train · \d+:\d\d AM/);
    expect(tab.ride.homeRow()).toContain("8:52 AM train canceled");
    expect(change(tab, "connection")).toMatch(/8:52 AM train canceled.*This train won’t run\..*Canceled · 16th Street \/ Mission.*See next train/s);
    expect(change(tab, "connection", true)).toMatch(/Your trip changes only if you use this one\..*Use the \d+:\d\d AM train/s);
    expect(tab.ride.active!.trip.legs[3]!.vehicleId).toBe(train.vehicleId);
    tab.press("h-use");
    expect(tab.ride.active!.trip.legs[3]!.vehicleId).not.toBe(train.vehicleId);
    expect(tab.show()).toMatch(/h-fact good.*Arrive about/s);
  });
  it("says which stop a live bus skips, and asks the rider who is on it to speak to the driver", () => {
    const bus = recorded.trip.legs[1]!, skips = (stop: string) => (leg: { vehicleId: string }) => leg.vehicleId === bus.vehicleId ? { skips: [stop] } : "runs" as const;
    const tab = browser(kept({ step: 1 })).open({ said: skips(bus.from) });
    tab.ride.follow();
    expect(tab.show()).toMatch(/h-fact warn.*AM bus skips Fillmore St &amp; Haight St.*Take another bus/s);
    expect(change(tab, "own")).toMatch(/AM bus skips.*This bus won’t stop at Fillmore St &amp; Haight St\..*Skips Fillmore/s);
    const on = browser(kept({ step: 1, on: true })).open({ said: skips(bus.from) });
    on.ride.follow();
    expect(on.show()).toContain("h-fact good");
    on.known.said = skips(bus.to);
    on.ride.heard();
    expect(on.show()).toMatch(/h-fact warn.*This bus skips 16th St &amp; Mission St.*Ask the driver for the closest stop/s);
    expect(on.ride.homeRow()).toContain("This bus skips 16th St &amp; Mission St");
  });
  it("hears of it between two reports, without answering the rider's Reconnect", () => {
    const tab = browser(kept({ step: 1, on: true })).open();
    tab.ride.follow();
    expect(tab.show()).toContain("h-fact good");
    tab.known.said = other(train.vehicleId);
    tab.ride.heard();
    expect(tab.show()).toContain("train canceled");
    tab.known.fresh = () => false;
    tab.ride.follow();
    tab.show();
    tab.press("h-reconnect");
    tab.ride.heard();
    expect(tab.show()).toContain("Reconnecting…");
  });
  it("still says so without reports, after a reload, and when nothing else is in sight", () => {
    const b = browser(kept({ step: 1, on: true })), first = b.open(gone);
    first.ride.follow();
    const tab = b.open({ vehicles: [], fresh: () => false });
    tab.ride.follow();
    expect(tab.show()).toMatch(/Using saved times.*Connecting 8:52 AM train canceled/s);
    expect(change(tab, "connection")).toContain("No later train is in sight yet.");
    expect(change(tab, "connection", true)).not.toContain("h-use");
  });
  it("has the rider who waits for it take another", () => {
    const tab = browser(kept({ step: 3 })).open({ ...gone, vehicles: gone.vehicles.map((v) => ({ ...v, time: train.startAt! - 60 })), now: train.startAt! - 60 });
    tab.ride.shareWith({ isOn: () => true, open() {} });
    tab.ride.follow();
    const html = tab.show();
    expect(html).toMatch(/h-fact warn.*8:52 AM train canceled.*Arrival depends on another train.*Take another train/s);
    expect(html).not.toMatch(/Board at about|Watch My Train|Missed the/);
    expect(change(tab, "own")).toContain("This train won’t run.");
  });
});
