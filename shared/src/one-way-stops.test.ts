import { expect, it } from "vitest";
import raw from "../data/city-network.json";
import { runs } from "./city-lines";

const names = (line: string, direction: number) => runs.find(r => r.line === line && r.direction === direction)!.calls.map(c => c.name);

it("a train stops only where its own direction does", () => {
  // Outbound the N stops at 23rd Avenue and goes past 22nd, where the trains inbound stop.
  expect(names("N", 0)).toContain("Judah St & 23rd Ave");
  expect(names("N", 0)).not.toContain("Judah St & 22nd Ave");
  expect(names("N", 1)).toContain("Judah St & 22nd Ave");
  expect(names("N", 1)).not.toContain("Judah St & 23rd Ave");
  const ways = raw.rail.stops as { x: number; y: number; name: string; lines: string[]; oneWay?: Record<string, number> }[];
  for (const { line, direction, calls } of runs) {
    for (const { name, x, y } of calls) {
      const stop = ways.find(s => s.x === x && s.y === y && s.name === name && s.lines.includes(line));
      // The M's last stop is the end of its path, which no stop has.
      if (stop) expect(stop.oneWay?.[line] ?? direction, `${line} at ${name}`).toBe(direction);
      else expect(`${line} ${name}`).toBe("M Balboa Park");
    }
  }
});

it("every platform of Muni's that one way uses is reached by it", () => {
  for (const { name, oneWay } of raw.rail.stops as { name: string; oneWay?: Record<string, number> }[]) {
    for (const [line, direction] of Object.entries(oneWay ?? {})) {
      // Trips that go on past Embarcadero, and the M’s platforms at Balboa Park, aren't the line's usual way.
      if (/Embarcadero & |San Jose Ave & Geneva Ave|Balboa Park/.test(name)) continue;
      expect(names(line, direction), `${line} at ${name}`).toContain(name);
    }
  }
});
