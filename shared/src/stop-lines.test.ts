import { expect, it } from "vitest";
import bus from "../../web/public/sf/bus.json";
import { type BusRoute, calling, setBuses } from "./city-planner";

const at = (name: string, line: string) => calling((bus.routes.find((r) => r.line === line)!.stops ?? []).find((s) => s.name === name)!);
const station = { name: "Embarcadero", x: 1040.02, y: 361.32 };

it("lists each way from a bus stop, and nothing before the buses are known", () => {
  expect(at("Haight St & Pierce St", "7")).toEqual([]);
  setBuses(bus.routes as unknown as BusRoute[]);
  expect(at("Haight St & Pierce St", "7").map(({ line, direction }) => `${line}:${direction}`)).toEqual(expect.arrayContaining(["7:0", "7:1"]));
});

it("leaves out trains that end at the station, and keeps BART both ways", () => {
  const lines = calling(station).filter((c) => c.mode !== "bus").map(({ line, destination }) => `${line} ${destination}`);
  expect(lines).toEqual(expect.arrayContaining(["J Balboa Park", "N 4th & King", "N Ocean Beach", "Yellow Antioch", "Yellow SFO"]));
  expect(lines).not.toContain("J Embarcadero");
});

it("has nothing where no line stops", () => expect(calling({ name: "Embarcadero", x: 0, y: 0 })).toEqual([]));
