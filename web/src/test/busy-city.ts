// A weekday rush on All SF: trains in both directions on every rail line, all
// at once in the Market Street subway. Positions follow the shipped tracks.
import type { Fix, Network } from "../map/sf";

const trains: Record<string, number> = {
  J: 6, K: 8, L: 10, M: 10, N: 16, T: 10, F: 10, CA: 6, PH: 10, PM: 8,
  Blue: 5, Green: 5, Red: 5, Yellow: 7, Caltrain: 4,
};

export function busyCity({ routes }: Pick<Network, "routes">, time: number): Fix[] {
  const fixes: Fix[] = [];
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (const { line, paths, directions } of routes) {
    const each = trains[line]! / 2;
    for (const direction of [0, 1]) {
      const path = paths[directions!.indexOf(direction)]!;
      const steps = path.slice(1).map(([x, y], i) => {
        const [u, v] = path[i]!;
        return { x: u, y: v, dx: x - u, dy: y - v, length: Math.hypot(x - u, y - v) };
      });
      const total = steps.reduce((sum, s) => sum + s.length, 0);
      const count = direction ? Math.floor(each) : Math.ceil(each);
      for (let n = 0; n < count; n++) {
        let left = total * (n + .1 + .8 * random()) / count;
        const step = steps.find(s => (left -= s.length) <= 0) ?? steps.at(-1)!;
        const t = Math.min(1, 1 + left / step.length);
        fixes.push({
          id: `${line}-${direction}-${n}`, line, direction, time, destination: `${line} ${direction} ${n}`,
          x: step.x + step.dx * t, y: step.y + step.dy * t,
          angle: (Math.atan2(step.dx, -step.dy) * 180 / Math.PI + 360) % 360,
        });
      }
    }
  }
  return fixes;
}
