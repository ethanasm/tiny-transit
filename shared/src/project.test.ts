import { describe, expect, it } from "vitest";
import manifestJson from "../../web/public/map/manifest.json";
import type { MapManifest } from "./contract";
import { fromMetres, metresBetween, project, unproject } from "./project";

const m = manifestJson as unknown as MapManifest;

describe("project", () => {
  it("puts the origin at the georef offsets", () => {
    const p = project(m, m.origin);
    expect(p.x).toBeCloseTo(768, 6);
    expect(p.y).toBeCloseTo(1060, 6);
  });

  it("round-trips through unproject", () => {
    const ll = unproject(m, { x: 506, y: 300 });
    const back = project(m, ll);
    expect(back.x).toBeCloseTo(506, 4);
    expect(back.y).toBeCloseTo(300, 4);
  });

  it("moves 100 m northeast straight down the screen, foreshortened", () => {
    const ne = fromMetres(m.origin, 100 * Math.SQRT1_2, 100 * Math.SQRT1_2);
    const p = project(m, ne);
    expect(p.x).toBeCloseTo(768, 0);
    expect(p.y - 1060).toBeCloseTo(100 * 7.3 * Math.SQRT1_2, 0);
    expect(metresBetween(m.origin, ne)).toBeCloseTo(100, 3);
  });
});
