import type { Pt } from "./view";
import { clamp, type Mode, type RailRoute } from "./sf";

export const trackUnit = (scale: number) => clamp(Math.sqrt(scale), .62, 1.4);
export const trackInk = (night: boolean) => night ? "#e6ecf6" : "#35485a";

const HOME_INK: Partial<Record<Mode, string>> = { metro: "#0f6e62", bart: "#1f3a60", train: "#c4302f", f: "#b58511" };

type Stroke = [width: number, color: string, ties?: boolean];

// Paint the map and the legend with the same cross sections. Only Caltrain
// has sleepers. Both edges of the BART tunnel stay continuous.
// `home` is the new home's daytime map, where F, Metro, BART and Caltrain each have a colour.
export function trackStrokes(mode: Mode, night: boolean, home = false): Stroke[] {
  const own = home && !night ? HOME_INK[mode] : undefined;
  const ink = own ?? trackInk(night);
  const paper = night ? "#0e1b2c" : "#fff";
  switch (mode) {
    case "metro": return [[6.5, paper], [4, ink]];
    case "bart": return [[10, paper], [7.5, ink], [2, paper]];
    case "train": return [[9, paper], [7, ink], [3.5, paper], [9, ink, true]];
    case "cable": return [[6, paper], [3.8, night ? "#ecd4ac" : "#7c6146"], [1, paper]];
    case "f": return [[6, paper], [4, ink], [1.6, paper]];
  }
}

export function strokeTrack(ctx: CanvasRenderingContext2D, path: Path2D, strokes: Stroke[], unit: number) {
  for (const [width, color, ties] of strokes) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width * unit;
    if (ties) {
      ctx.save();
      ctx.lineCap = "butt";
      ctx.setLineDash([1.3 * unit, 7 * unit]);
      ctx.stroke(path);
      ctx.restore();
    } else ctx.stroke(path);
  }
}

export function marketTaper({ x, y }: Pt, mode: "bart" | "f") {
  const west = mode === "bart" ? (x - 852) / 13 : (x - 735) / 15;
  const distance = Math.abs(y - (495 - .74 * (x - 861)));
  return clamp(Math.min(west, (1055 - x) / 12, (15 - distance) / 8), 0, 1);
}

// Give coincident services separate lanes at overview scale. The fixed
// normal is perpendicular to the Market Street alignment in the city art.
// Fade back onto the actual tracks before street-level vehicle rendering.
export function marketPoint(point: Pt, mode: Mode | "bus", scale: number): Pt {
  if ((mode !== "bart" && mode !== "f") || scale >= 7) return point;
  const { x, y } = point;
  const taper = marketTaper(point, mode);
  const offset = (mode === "bart" ? 6.5 : -5.5) * trackUnit(scale) * clamp((7 - scale) / 4, 0, 1) / scale;
  return { x: x + .595 * taper * offset, y: y + .804 * taper * offset };
}

export function marketLanes(paths: RailRoute["paths"], mode: "bart" | "f", scale: number): RailRoute["paths"] {
  return paths.map(path => path.map(([x, y]) => {
    const p = marketPoint({ x, y }, mode, scale);
    return [p.x, p.y];
  }));
}
