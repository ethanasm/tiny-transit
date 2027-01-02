import { packTimes, stopsKey } from "@tms/shared/city-bus-times";
import { describe, expect, it } from "vitest";
import type { BusRoute, Network } from "../map/sf";
import { card, changeFact, liftFact, more, rowFacts } from "./alerts";
import type { RowId } from "./screens";
import { type Notice, type Service, changesAt, current, liftAt, linesAt, stopsOf, summary, summaryText } from "./service";
import { type Pair, type Spacing, spacingFacts } from "./spacing";
import { ahead, lateness, trainOf } from "./trains";

/** 9:30 AM in San Francisco. */
const NOW = 1_798_651_800, M = 60;
const PIERCE = { name: "Haight St & Pierce St", x: 40, y: 5 }, POWELL = { name: "Powell", x: 50, y: 0 };
const rail: Network = { labels: [], routes: [], stops: [{ name: "Powell", x: 52, y: 0, lines: ["Yellow"], bart: "POWL" }, { name: "Powell", x: 50, y: 0, lines: ["N"] }] };
const bus: BusRoute = {
  line: "7", name: "Haight-Noriega", paths: [],
  stops: [["Transit Center", 90, 0], ["Haight St & Pierce St", 40, 0], ["Ocean Beach", 0, 0], ["Ocean Beach", 0, 1], ["Haight St & Pierce St", 41, 1], ["Transit Center", 90, 1]]
    .map(([name, x, direction]) => ({ name: String(name), x: Number(x), y: 5, direction: Number(direction) })),
};
const notice = (id: string, ...lines: string[]): Notice => ({ id, header: id, about: lines.map((line) => ({ line })) });
const service = (over: Partial<Service> = {}, items: Notice[] = [], known = true): Service => ({
  generatedAt: NOW, notices: { muni: { time: NOW - 8, known, items }, bart: { time: NOW - 16, known: true, items: [] } },
  elevators: { time: NOW - 38, known: true, text: "All elevators are in service.", stations: [] }, ...over,
});
const run = (tripId: string, line: string, direction: 0 | 1) => ({ tripId, line, direction, serviceDay: "20261230" });
const due = (...times: [number, number][]) => packTimes(stopsKey(bus.stops!), times.map(([index, at]) => ({ index, at })));
const row = (line: string, mode: string, sign: string, direction: number): RowId => ({ key: `${line}:${sign}`, line, mode, sign, direction });
const at = (s: Service, stop = PIERCE, now = NOW) => changesAt(s, stop, rail, [bus], now);

describe("trips that are called off", () => {
  const off = service({ trips: { time: NOW - 12, known: true, cancelled: [
    { ...run("a", "7", 0), due: due([0, NOW], [1, NOW + 18 * M], [2, NOW + 40 * M]) },
    { ...run("b", "7", 1), due: due([3, NOW - 30 * M], [4, NOW - 3 * M], [5, NOW + 20 * M]) },
    { ...run("c", "7", 0), due: due([0, NOW + 60 * M], [1, NOW + 70 * M]) },
    { ...run("d", "7", 0), due: [1, 1, NOW + 5 * M] },
    run("e", "7", 0),
    { ...run("n", "N", 0), stops: { Powell: NOW + 5 * M, "Ocean Beach": NOW + 50 * M } },
  ] } });
  it("finds those due here in the next hour, by the stop's own times", () => {
    expect(at(off)).toEqual([{ id: "a:20261230", agency: "Muni", line: "7", direction: 0, at: NOW + 18 * M, skips: false, toward: "Ocean Beach", time: NOW - 12, stop: PIERCE.name }]);
    expect(at(off, POWELL).map((c) => [c.id, c.toward])).toEqual([["n:20261230", "Ocean Beach"]]);
    expect(at(off, { ...PIERCE, x: 400 })).toEqual([]);
    expect(at(off, { ...PIERCE, name: "toString" })).toEqual([]);
  });
  it("tells a skipped stop from a trip that won't run", () => {
    const [skip] = at(service({ trips: { time: NOW, known: true, skipping: [{ ...run("s", "7", 0), stops: [{ stop: PIERCE.name, index: 1, at: NOW + 18 * M }, { stop: PIERCE.name }] }] } }));
    expect(changeFact(skip!, "bus", NOW)).toMatchObject({ title: "9:48 AM bus skips this stop", text: "It continues toward Ocean Beach." });
    expect(changeFact(at(off)[0]!, "bus", NOW)).toEqual({ kind: "warn", title: "9:48 AM trip canceled", text: "This bus won’t run at any stop.", source: "Muni · 12s ago" });
  });
  it("has BART's for its station only", () => {
    const train = (station: string, time = NOW + 15 * M) => ({ station, sign: "Antioch", line: "Yellow", direction: 0 as const, time });
    const s = service({ trains: { time: NOW - 14, known: true, cancelled: [train("POWL"), train("MONT"), train("POWL", NOW + 90 * M)] } });
    expect(at(s, POWELL).map((c) => changeFact(c, "train", NOW, true))).toEqual([{ kind: "warn", title: "Yellow · 9:45 AM train canceled", text: "This train to Antioch won’t run.", source: "BART · 14s ago" }]);
    expect(at(s)).toEqual([]);
  });
  it("puts each under its row once, with one notice", () => {
    // A bus's rows have inbound first, and its route the other way around.
    const rows = [row("7", "bus", "Transit Center", 0), row("7", "bus", "Ocean Beach", 1), row("N", "metro", "Ocean Beach", 1)];
    const s = { ...off, notices: service({}, [{ id: "elsewhere", header: "", about: [{ line: "7", stopId: "1" }] }, notice("first", "7"), notice("second", "7")]).notices };
    // The sign says it another way than the last stop's name.
    expect(rowFacts([row("7", "bus", "48th Ave", 1)], () => "bus", at(s), undefined, PIERCE.name, NOW).get("7:48th Ave")![0]!.fact).toMatchObject({ title: "9:48 AM trip canceled", text: "This bus won’t run at any stop." });
    const facts = rowFacts(rows, () => "bus", at(s), s, PIERCE.name, NOW);
    expect([...facts].map(([key, all]) => [key, all.map((f) => f.id)])).toEqual([["7:Ocean Beach", ["a:20261230"]], ["7:Transit Center", ["n-first"]]]);
    expect([...rowFacts([], () => "bus", at(s), s, PIERCE.name, NOW)].map(([key, [f]]) => [key, f!.fact.title])).toEqual([["", "7 · 9:48 AM trip canceled"]]);
  });
});

describe("elevators", () => {
  const OUT = "There are 3 elevators out of service at this time: COLM: Station - SF/East Bay/SFO Airport; POWL: Station - Richmond/Bay Point; PITT: Station - SF/East Bay";
  const lift = (text: string, stations: string[], known = true) => ({ time: NOW - 38, known, text, stations });
  it("only calls a station clear when BART's whole list was read", () => {
    expect(liftAt(lift(OUT, ["COLM", "POWL", "PITT"]), "POWL")).toEqual({ is: "out", where: "Station - Richmond/Bay Point" });
    expect(liftAt(lift(OUT, ["COLM", "POWL", "PITT"]), "16TH")).toEqual({ is: "clear" });
    expect(liftAt(lift("All elevators are in service.", []), "16TH")).toEqual({ is: "clear" });
    for (const text of ["", "Elevator news", OUT.replace("3", "4"), OUT.replace("There are 3 elevators", "Some"), "Not all elevators are in service"]) {
      expect(liftAt(lift(text, []), "16TH"), text).toEqual({ is: "unknown", silent: false });
    }
  });
  it("doesn't take silence for a repair", () => {
    const fact = (l: ReturnType<typeof lift>, code: string) => liftFact(liftAt(l, code), l.time, NOW);
    expect(fact(lift(OUT, ["POWL"], false), "POWL")).toMatchObject({ kind: "neutral", title: "Elevator status unknown", source: "BART · Last report 9:29 AM" });
    expect(fact(lift(OUT, ["POWL"], false), "16TH")).toMatchObject({ kind: "neutral", source: "BART · No recent report" });
    expect(liftFact(liftAt(lift(OUT, ["POWL"]), "POWL"), NOW, NOW, "Powell").title).toBe("Powell: elevator out of service");
  });
});

describe("the count of notices", () => {
  const text = (s: Service | undefined, stations: string[], ...lines: string[]) => summaryText(summary(s, new Set(lines), stations, s ? at(s) : []));
  const out = { elevators: { time: NOW, known: true, text: "There is 1 elevator out of service at this time: POWL: Street", stations: ["POWL"] } };
  it("has those about these lines and stations, or about no line", () => {
    expect(text(service({}, [notice("a", "7"), notice("b", "N"), notice("c")]), [], "7")).toBe("2 active notices");
    expect(text(service(out), ["POWL"], "7", "Yellow")).toBe("1 active notice");
    expect(text(service(out), ["16TH"], "Yellow")).toBe("No active notices");
  });
  it("only calls it clear when every agency has said so", () => {
    expect(text(service(), [], "7")).toBe("No active notices");
    for (const s of [text(undefined, [], "7"), text(service({}, [], false), [], "7"), text(service(), [], "7", "Caltrain"), text(service(), []), text(service({ elevators: { known: false, text: "", stations: [] } }), ["POWL"], "Yellow")]) expect(s).toBe("Notices unavailable");
  });
});

describe("what isn't known", () => {
  const count = (s: Service, now: number, ...lines: string[]) => summaryText(summary(current(s, now), new Set(lines), ["POWL"]));
  it("doesn't call all clear on an old answer, nor the elevators", () => {
    expect([299, 300].map((s) => count(service(), NOW + s, "7", "Yellow"))).toEqual(["No active notices", "Notices unavailable"]);
    expect(liftAt(current(service(), NOW + 300)!.elevators, "POWL").is).toBe("unknown");
    // What was wrong still is, as far as anyone has said.
    expect(count(service({}, [notice("a", "7")]), NOW + 7200, "7")).toBe("1 active notice");
  });
  it("counts a trip that is called off without a time, and a list that is not whole", () => {
    for (const trips of [{ known: false }, { known: true, cancelled: [run("x", "7", 0)] }]) expect(count(service({ trips }), NOW, "7")).toBe("Notices unavailable");
    expect(count(service({ trips: { known: true, cancelled: [run("x", "22", 0)] } }), NOW, "7")).toBe("No active notices");
    expect(count(service({ trains: { time: null, known: false, cancelled: [] } }), NOW, "Yellow")).toBe("Notices unavailable");
  });
  it("counts a trip that is called off on a line with no row left", () => {
    const s = service({ trips: { known: true, cancelled: [{ ...run("a", "7", 0), due: due([1, NOW + 5 * M], [2, NOW + 40 * M]) }] } });
    expect(summaryText(summary(s, new Set(["22"]), [], at(s)))).toBe("1 active notice");
    expect(summaryText(summary(s, new Set(), [], at(s)))).toBe("1 active notice");
  });
  it("keeps a notice for one side of the street from the other way's row", () => {
    const rows = [row("7", "bus", "Transit Center", 0), row("7", "bus", "Ocean Beach", 1)], here = { line: "7", stopId: "1", stop: PIERCE.name };
    const under = (about: Notice["about"]) => [...rowFacts(rows, () => "bus", [], service({}, [{ id: "a", header: "a", about }]), PIERCE.name, NOW).keys()];
    expect([under([{ ...here, direction: 0 }]), under([{ ...here, direction: 1 }]), under([here]), under([{ line: "7" }])]).toEqual([["7:Ocean Beach"], ["7:Transit Center"], [""], ["7:Transit Center"]]);
  });
  it("knows a stop's lines from the map when none is coming", () =>
    expect([linesAt(POWELL, rail, [bus]), linesAt(PIERCE, rail, [bus, { ...bus, line: "GG:101" }])]).toEqual([["Yellow", "N"], ["7"]]));
  it("says which stops a notice is for, if it is for some alone", () => {
    const about = (...stops: (string | undefined)[]) => stopsOf({ id: "", header: "", about: stops.map((stop) => ({ line: "7", ...(stop && { stop }) })) });
    expect([about("A", "A"), about("A", "B"), about("A", undefined), about()]).toEqual(["A", "A and B", undefined, undefined]);
    expect(about("A", "B", "C")).toBe("A and 2 more stops");
  });
  it("doesn't give a trip that is called off the sign of another one that way", () => {
    const s = service({ trips: { known: true, cancelled: [{ ...run("a", "7", 0), due: due([0, NOW], [1, NOW + 5 * M], [2, NOW + 40 * M]) }] } });
    const rows = [row("7", "bus", "Ortega", 1), row("7", "bus", "Divisadero", 1)];
    expect(rowFacts(rows, () => "bus", at(s), undefined, PIERCE.name, NOW).get("7:Ortega")![0]!.fact.text).toBe("This bus to Ocean Beach won’t run at any stop.");
  });
});

describe("a BART train", () => {
  const answer = { time: NOW, known: true, trains: { "1": { cars: 10, delay: 190 } }, platforms: { "1": { POWL: "2" }, "2": { POWL: "1" } } };
  it("has its cars and delay only if it was told from the others, and its platform anyway", () => {
    expect(trainOf(answer, "bart:1", "POWL")).toEqual({ cars: 10, delay: 190, platform: "2" });
    expect(trainOf(answer, "bart:2", "POWL")).toEqual({ platform: "1" });
    expect(trainOf({ ...answer, known: false }, "bart:1", "POWL")).toEqual({ platform: "2" });
    expect([trainOf(answer, "muni:1", "POWL"), trainOf(undefined, "bart:1", "POWL"), trainOf(answer, undefined, "POWL")]).toEqual([{}, {}, {}]);
  });
  it("is late from a minute on", () => expect([undefined, 0, 59, 60, 190].map(lateness)).toEqual(["Unknown", "On time", "On time", "1 min late", "3 min late"]));
  it("goes on to the next stations, and out of the city", () => {
    const name = (code: string) => code;
    expect(ahead("16TH", 0, "Antioch", name)).toEqual(["CIVC", "POWL", "MONT", "EMBR", "West Oakland"]);
    expect(ahead("GLEN", 1, "Millbrae", name)).toEqual(["BALB", "Daly City"]);
    expect(ahead("16TH", 0, "MONT", name)).toEqual(["CIVC", "POWL", "MONT"]);
    expect(ahead("COLM", 0, "Antioch", name)).toEqual([]);
  });
});

describe("the spacing of a line", () => {
  const base = { line: "7", direction: 0 as const, stopId: "1", stop: "Haight St & Pierce St", time: NOW - 18, expires: NOW + 300 };
  const who = (n: string) => ({ tripId: n, vehicleId: `muni:${n}` });
  const pair = (a: string, b: string, at: number, seconds: number, over: Partial<Pair> = {}): Pair => ({ ...base, first: who(a), second: who(b), at, seconds, usual: 12 * M, ...over });
  const answer: Spacing = { time: NOW - 18, expires: NOW + 300, known: true,
    late: [{ ...base, ...who("9"), at: NOW + 20 * M, seconds: 5 * M }, { ...base, ...who("8"), line: "22", at: NOW + M, seconds: 5 * M }],
    bunches: [pair("1", "2", NOW + 7 * M, 2 * M)], gaps: [pair("2", "3", NOW + 9 * M, 25 * M), pair("3", "4", NOW + 34 * M, 30 * M)] };
  const facts = (a: Spacing | undefined, now = NOW) => spacingFacts(a, "7", "bus", now, (id) => (id === "muni:1" ? "Ocean Beach" : undefined))?.map((f) => f.fact);
  it("says what is late, close together and far apart, each once", () => {
    expect(facts(answer)).toEqual([
      { kind: "warn", title: "7 · 5 min late", text: "The bus is expected at Haight St & Pierce St at 9:50 AM instead of 9:45 AM.", source: "Muni · 18s ago" },
      { kind: "neutral", title: "7 · Close together", text: "Two buses to Ocean Beach are due at Haight St & Pierce St in 7 and 9 min.", source: "2 min apart · Then a 25 min gap · 18s ago" },
      { kind: "neutral", title: "7 · 30 min gap", text: "After the bus due at Haight St & Pierce St at 10:04 AM, the next is expected at 10:34 AM.", source: "Usually about 12 min · 18s ago" },
    ]);
  });
  it("drops each when its own time is up, or its vehicle has gone by", () => {
    expect(facts(answer, NOW + 300)).toEqual([]);
    expect(facts({ ...answer, late: [], gaps: [] }, NOW + 8 * M)).toEqual([]);
    expect(facts({ ...answer, bunches: [pair("1", "2", NOW + 7 * M, 40, { expires: NOW })] })!.map((f) => f.title)).toEqual(["7 · 5 min late", "7 · 25 min gap", "7 · 30 min gap"]);
    expect(facts(undefined)).toBeUndefined();
  });
});

it("writes an agency's words as text, and only web addresses as links", () => {
  expect(card({ kind: "warn", title: "<b>", source: "&" })).toMatch(/&lt;b&gt;.*<small>&amp;<\/small>/);
  expect([more("javascript:alert(1)"), more(undefined), more('https://a.b/"')]).toEqual(["", "", expect.stringContaining('href="https://a.b/&quot;"')]);
});
