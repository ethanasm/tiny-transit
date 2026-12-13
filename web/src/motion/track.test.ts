import { describe, expect, it } from "vitest";
import { Track, carPositions } from "./track";

// Up the screen 200 px, then right 200 px: a 90 degree bend at s = 200.
const bend = new Track([
  { x: 0, y: 0 },
  { x: 0, y: -200 },
  { x: 200, y: -200 },
]);

describe("Track", () => {
  it("measures its length in map pixels", () => expect(bend.length).toBeCloseTo(400, 9));

  it("finds the point at a distance along it", () => {
    expect(bend.pointAt(50)).toEqual({ x: 0, y: -50 });
    expect(bend.pointAt(250)).toEqual({ x: 50, y: -200 });
  });

  it("gives the direction of travel in degrees clockwise from screen up", () => {
    expect(bend.angleAt(100)).toBeCloseTo(0, 9);
    expect(bend.angleAt(300)).toBeCloseTo(90, 9);
  });

  it("turns gradually through a bend when asked for the direction over a span", () => {
    const a = bend.angleAt(200, 40);
    expect(a).toBeGreaterThan(30);
    expect(a).toBeLessThan(60);
  });

  it("locates a point: distance along, and offset to the left of travel on screen", () => {
    const r = bend.locate({ x: -10, y: -120 });
    expect(r.s).toBeCloseTo(120, 9);
    expect(r.offset).toBeCloseTo(10, 9); // travelling up the screen, left is -x
    expect(bend.locate({ x: 120, y: -190 }).offset).toBeCloseTo(-10, 9);
  });

  it("converts between map pixels and ground metres per segment", () => {
    // Up the screen is foreshortened: 100 px there is 200 m on the ground, while across it 100 px is 100 m.
    const t = new Track(
      [{ x: 0, y: 0 }, { x: 0, y: -100 }, { x: 100, y: -100 }],
      [{ e: 0, n: 0 }, { e: 0, n: 200 }, { e: 100, n: 200 }],
    );
    expect(t.metres).toBeCloseTo(300, 9);
    expect(t.metresAt(50)).toBeCloseTo(100, 9);
    expect(t.metresAt(150)).toBeCloseTo(250, 9);
    expect(t.sAt(250)).toBeCloseTo(150, 9);
  });

  it("counts a pixel as a metre when it has no ground points", () => expect(bend.metresAt(123)).toBe(123));
});

describe("carPositions", () => {
  const onTrack = (p: { x: number; y: number }) => Math.abs(bend.locate(p).offset);

  it("puts every car centre on the track through a 90 degree bend, each car turned its own way", () => {
    const cars = carPositions(bend, 230, 2, 40);
    expect(cars).toHaveLength(2);
    for (const c of cars) expect(onTrack(c)).toBeLessThan(1);
    expect(cars[0]).toMatchObject({ x: 30, y: -200 });
    expect(cars[1]).toMatchObject({ x: 0, y: -190 });
    expect(cars[0]!.angle).toBeCloseTo(90, 6);
    expect(Math.abs(cars[1]!.angle - cars[0]!.angle)).toBeGreaterThan(20);
  });

  it("takes a length per car when the cars differ", () => {
    const cars = carPositions(bend, 100, 3, [40, 30, 30]);
    expect(cars.map((c) => c.y)).toEqual([-100, -65, -35]);
  });

  it("keeps cars in line behind the start of the track instead of piling them up", () => {
    const cars = carPositions(bend, 10, 2, 40);
    expect(cars[1]).toMatchObject({ x: 0, y: 30 });
  });
});
