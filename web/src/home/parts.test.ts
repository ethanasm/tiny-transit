import { describe, expect, it } from "vitest";
import type { BusRoute, Network } from "../map/sf";
import { HomeCamera } from "./camera";
import { Finder, allStops } from "./finder";
import { esc } from "./html";
import { arrowsAlong, pickVehicles, railHeading, routesFor } from "./routes";
import { type Notice, type Service, summary, summaryText } from "./service";
import type { Row } from "./times";

const rail: Network = {
  labels: [],
  routes: [{ line: "N", agency: "muni", mode: "metro", color: "", directions: [0, 1, 0], paths: [[[0, 0], [50, 0], [100, 0]], [[100, 1], [50, 1], [0, 1]], [[0, 0], [9, 9]]] }],
  stops: [{ name: "Ocean Beach", x: 0, y: 0, lines: ["N"] }, { name: "Powell", x: 50, y: 0, lines: ["N"] }, { name: "4th & King", x: 100, y: 0, lines: ["N"] }],
};
const bus: BusRoute = {
  line: "7", name: "Haight-Noriega", directions: [0, 1], paths: [[[0, 5], [90, 5]], [[90, 6], [0, 6]]],
  stops: [["Haight St & Pierce St", 40, 0], ["Ocean Beach", 0, 0], ["Haight St & Pierce St", 41, 1], ["Transit Center Bay E", 90, 1], ["Powell", 52, 1]]
    .map(([name, x, direction]) => ({ name: String(name), x: Number(x), y: 5, direction: Number(direction) })),
};
const row = (line: string, mode: string, sign: string, direction: number): Row => ({ key: sign, line, mode, sign, direction, times: [] });

describe("the open stop's lines", () => {
  it("draws both ways of a bus, each to where its sign says", () => {
    expect(routesFor([row("7", "bus", "Ocean Beach", 1), row("7", "bus", "Transit Center", 0)], rail, [bus]))
      .toMatchObject([{ line: "7", paths: bus.paths, ends: [{ name: "Ocean Beach", x: 0 }, { name: "Transit Center", x: 90 }] }]);
  });
  it("draws one way of a train by its main service", () => {
    const [n] = routesFor([row("N", "metro", "Ocean Beach", 0)], rail, []);
    expect(n).toMatchObject({ paths: [[[100, 1], [50, 1], [0, 1]]], ends: [{ name: "Ocean Beach", x: 0 }] });
    expect(n!.stops.map((s) => s.x)).toEqual([100, 50, 0]);
  });
  it("knows which way a train goes on, and how it came to its last stop", () => {
    expect([[0, 50], [1, 50], [0, 100], [1, 100]].map(([way, x]) => railHeading(rail, "N", way!, { x: x!, y: 0 }))).toEqual([90, -90, 90, -90]);
    expect(railHeading(rail, "N", 0, { x: 50, y: 60 })).toBeUndefined();
    expect(railHeading(rail, "J", 0, { x: 50, y: 0 })).toBeUndefined();
  });
  it("keeps arrows off the bends, and pointing along the line", () => {
    const arrows = arrowsAlong([[0, 0], [100, 0], [100, 3], [200, 3]], 40, 10);
    expect(arrows.map((a) => a.x)).toEqual([20, 60, 105, 145, 185].map((x) => expect.closeTo(x, -1)));
    expect(arrows.every((a) => a.angle === 0)).toBe(true);
  });
});

it("shows one vehicle of each line, the same one for as long as there is room", () => {
  const v = (id: string, line: string, x: number) => ({ id, line, at: { x, y: 0 } });
  const all = [v("a", "N", 0), v("b", "N", 100), v("c", "F", 90), v("d", "7", 300), v("e", "F", 400)];
  const pick = (held: string[], taken: number[]) => pickVehicles(all, new Set(held), taken.map((x) => ({ x, y: 0 })), (p) => p.x < 350).map((p) => p.id);
  expect(pick([], [0])).toEqual(["b"]);
  expect(pick(["a"], [200])).toEqual(["a", "c"]);
});

describe("the camera", () => {
  const cam = new HomeCamera();
  cam.resize(390, 402, false);
  it("fills the view with the whole city, and can't be dragged off it", () => {
    expect(cam.ox).toBeLessThanOrEqual(0);
    expect(cam.ox + 1500 * cam.scale).toBeGreaterThanOrEqual(390);
    const { spot } = cam;
    cam.pan(80, 80);
    expect(cam.spot).toEqual(spot);
  });
  it("keeps the point under a pinch, and stops at the city's edges", () => {
    const at = { x: 200, y: 250 }, point = cam.world(at);
    cam.zoomBy(3, at);
    expect(cam.screen(point).x).toBeCloseTo(at.x);
    expect(cam.screen(point).y).toBeCloseTo(at.y);
    cam.pan(1e5, 1e5);
    expect(cam.ox).toBeLessThanOrEqual(0);
    cam.zoomBy(99);
    expect(cam.zoom).toBe(5);
    cam.reset();
    expect(cam.zoom).toBe(1);
  });
});

describe("the search", () => {
  const stops = allStops(rail, [bus, { ...bus, line: "GG:101" }]);
  const finder = new Finder(stops, new Map([["7", "Haight-Noriega"]]));
  it("has each corner once, with the lines of all its stops", () => {
    expect(stops.find((s) => s.name === "Powell")!.lines).toEqual(["N", "7"]);
    expect(stops.filter((s) => s.name === "Haight St & Pierce St")).toHaveLength(1);
    expect(stops.flatMap((s) => s.lines)).not.toContain("GG:101");
  });
  it("finds a stop by the start of its words, and a line by its number or name", () => {
    expect(finder.find("pierce and haight").map((s) => s.name)).toEqual(["Haight St & Pierce St"]);
    const twins = new Finder([{ name: "Balboa St", x: 750, y: 540, lines: ["31"] }, { name: "Balboa", x: 0, y: 0, lines: ["J"] }, { name: "Balboa", x: 1, y: 0, lines: ["Blue"] }]);
    expect(twins.find("balboa")).toMatchObject([{ name: "Balboa", lines: ["Blue", "J"] }, { name: "Balboa St" }]);
    expect(finder.find("7", { x: 0, y: 0 })[0]!.name).toBe("Ocean Beach");
    expect(finder.find("haight noriega").length).toBeGreaterThan(2);
    expect(finder.find("nowhere")).toEqual([]);
    expect(finder.find(" ")).toEqual([]);
  });
});

describe("notices", () => {
  const notice = (id: string, ...lines: string[]): Notice => ({ id, header: id, about: lines.map((line) => ({ line })) });
  const service = (items: Notice[], known = true, stations: string[] = []): Service =>
    ({ generatedAt: 0, notices: { muni: { known, items }, bart: { known: true, items: [] } }, elevators: { known: true, text: "Out at Powell", stations } });
  const text = (s: Service | undefined, ...lines: string[]) => summaryText(summary(s, new Set(lines)));
  it("counts those about these lines, or about no line", () => {
    expect(text(service([notice("a", "7"), notice("b", "N"), notice("c")]), "7")).toBe("2 active notices");
    expect(text(service([], true, ["POWL"]), "7", "Yellow")).toBe("1 active notice");
  });
  it("only calls it clear when every agency has said so", () => {
    expect(text(service([]), "7")).toBe("No active notices");
    for (const s of [text(undefined, "7"), text(service([], false), "7"), text(service([]), "7", "Caltrain"), text(service([]))]) expect(s).toBe("Notices unavailable");
  });
});

it("writes what a feed says as text", () => expect(esc(`<img onerror="x">&'`)).toBe("&lt;img onerror=&quot;x&quot;&gt;&amp;&#39;"));
