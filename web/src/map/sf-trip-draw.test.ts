import { expect, it } from "vitest";
import * as planner from "@tms/shared/city-planner";
import { SfCamera } from "./sf";
import { drawTrip, fitTrip } from "./sf-trip-draw";

it("frames a southern station and approaching train above the trip sheet", () => {
  const cam = new SfCamera();
  cam.resize(390, 700);
  const church = { x: 780, y: 553 }, balboa = { x: 633, y: 897 };
  const train = { id: "K1", line: "K", x: 1045, y: 359, angle: 234, time: 0 };
  const path = [church, { x: 489, y: 740 }, balboa];
  for (const vehicles of [[], [train]]) {
    cam.makeRoom(0, 350);
    fitTrip(cam, [{ path, vehicleId: train.id }], vehicles);
    for (const p of [...path, ...vehicles]) {
      const { x, y } = cam.screen(p);
      expect(x).toBeGreaterThan(25);
      expect(x).toBeLessThan(365);
      expect(y).toBeGreaterThan(25);
      expect(y).toBeLessThan(325);
    }
    cam.clearInsets();
    expect(cam.middle).toEqual({ x: 195, y: 350 });
  }
});

it("draws the way the train comes in its line's color, with the start of the trip still at the rider", () => {
  const cam = new SfCamera();
  cam.resize(390, 700);
  const strokes: string[] = [], dots: { x: number; y: number; fill: string }[] = [], names: string[] = [];
  let arc = { x: 0, y: 0 };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (o, k) => k === "stroke" ? () => strokes.push(String(o.strokeStyle)) : k === "arc" ? (x: number, y: number) => { arc = { x, y }; } :
      k === "fill" ? () => dots.push({ ...arc, fill: String(o.fillStyle) }) : k === "fillText" ? (t: string) => names.push(t) :
      k === "measureText" ? () => ({ width: 40 }) : k in o ? o[k as string] : () => {},
    set: (o, k, v) => { o[k as string] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  const leg = { minutes: 1, metres: 1, line: "", mode: "", destination: "", stops: 0, wait: 0, vehicleId: "" };
  const home = { x: 700, y: 500 }, church = { x: 780, y: 553 }, castro = { x: 740, y: 600 };
  drawTrip(ctx, cam, [
    { ...leg, kind: "ride", line: "M", from: "Church", to: "Church", path: [castro, church], approach: true },
    { ...leg, kind: "walk", from: "Home", to: "Church", path: [home, church] },
  ], () => "#008547");
  expect(strokes).toContain("#008547");
  expect(names).toEqual(["Church"]);
  expect(dots).toContainEqual({ ...cam.screen(home), fill: "#217aff" });
  expect(dots).not.toContainEqual({ ...cam.screen(castro), fill: "#217aff" });
});

it("keeps a transfer station label clear of both the walk origin and destination dots", () => {
  const chinatown = { x: 951, y: 342 };
  const unionSquare = { x: 963.52, y: 402.76 };
  const powell = { x: 953.05, y: 425.31 };
  const tTrain = { id: "t1", line: "T", x: 1054, y: 862, angle: 12, time: 0 };
  const leg = { minutes: 5, metres: 300, line: "", mode: "", destination: "", stops: 0, wait: 0, vehicleId: "" };
  const legs = [
    { ...leg, kind: "ride" as const, line: "T", mode: "metro", from: "Union Square/Market", to: "Union Square/Market", path: [chinatown, unionSquare], vehicleId: "t1", approach: true as const },
    { ...leg, kind: "walk" as const, from: "Powell", to: "Union Square/Market", path: [powell, unionSquare] },
  ];
  for (const vp of [{ w: 1440, h: 900, left: 406, bottom: 0 }, { w: 390, h: 844, left: 0, bottom: 340 }]) {
    const cam = new SfCamera();
    cam.resize(vp.w, vp.h);
    cam.makeRoom(vp.left, vp.bottom);
    fitTrip(cam, legs, [tTrain]);
    const pills: { x: number; y: number; w: number; h: number }[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (o, k) => k === "roundRect" ? (x: number, y: number, w: number, h: number) => { pills.push({ x, y, w, h }); } :
        k === "measureText" ? () => ({ width: 136 }) : k in o ? o[k as string] : () => {},
      set: (o, k, v) => { o[k as string] = v; return true; },
    }) as unknown as CanvasRenderingContext2D;
    drawTrip(ctx, cam, legs, () => "#d31245");
    expect(pills).toHaveLength(1);
    const pill = pills[0]!;
    expect(pill.y + pill.h).toBeLessThanOrEqual(cam.open.height);
    for (const [pt, minDist] of [[powell, 12], [unionSquare, 14]] as const) {
      const s = cam.screen(pt);
      const dx = Math.max(0, pill.x - s.x, s.x - (pill.x + pill.w));
      const dy = Math.max(0, pill.y - s.y, s.y - (pill.y + pill.h));
      expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(minDist);
    }
  }
});

/** The names that a planned trip draws on a phone, and how far each is from its stop, in rows (32 px) up or down. */
function phoneLabels(from: string, to: string, bottom: number) {
  const place = (name: string) => planner.search(name)[0]!;
  return planner.trips(place(from), place(to), [], 1_800_000_000).map(({ legs }) => {
    const cam = new SfCamera();
    cam.resize(390, 844);
    cam.makeRoom(0, bottom);
    fitTrip(cam, legs, []);
    const drawn = new Map<string, number>();
    const stops = legs.flatMap(l => l.kind === "ride" ? [{ name: l.from, ...cam.screen(l.path[0]!) }, { name: l.to, ...cam.screen(l.path.at(-1)!) }] : []);
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (o, k) => k === "fillText" ? (name: string, _x: number, y: number) => {
        drawn.set(name, Math.min(...stops.filter(s => s.name === name).map(s => Math.abs(s.y - y))) / 32);
      } : k === "measureText" ? (text: string) => ({ width: text.length * 7.2 }) : k in o ? o[k as string] : () => {},
      set: (o, k, v) => { o[k as string] = v; return true; },
    }) as unknown as CanvasRenderingContext2D;
    drawTrip(ctx, cam, legs, () => "#d31245");
    return { last: stops.at(-1)!.name, drawn };
  });
}

it("always names the last stop on a phone, however crowded the trip is", () => {
  for (const [from, to] of [["Church", "Chase Center"], ["Chase Center", "Church"]] as const) {
    for (const bottom of [480, 520, 560]) {
      const options = phoneLabels(from, to, bottom);
      expect(options.length).toBeGreaterThan(1);
      for (const { last, drawn } of options) expect([...drawn.keys()], `${from} to ${to}, ${bottom}`).toContain(last);
    }
  }
});

it("keeps a name beside its stop when the only spots clear of the route are further off", () => {
  for (const { drawn } of phoneLabels("Balboa Park", "Chinatown", 420)) {
    if (drawn.has("Montgomery")) expect(drawn.get("Montgomery")).toBeLessThanOrEqual(1);
  }
});
