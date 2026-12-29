// Places the station outlines and exits on the All SF map, for the web page and the iPhone app.
// Run it after editing shared/data/market-stations.json: npm run build:stations
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { locate } from "../../shared/src/city-places";

export interface Station {
  placeIds: string[];
  outline: number[][];
  exits: { lat: number; lon: number; landing?: number[]; ref?: string; lift?: boolean }[];
}

const read = (path: string) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
export const stations = (): Station[] => JSON.parse(read("shared/data/market-stations.json"));

function at(lat: number, lon: number): [number, number] {
  const p = locate(lat, lon);
  if (!p) throw new Error(`${lat}, ${lon} is outside the All SF map`);
  const round = (n: number) => Math.round(n * 1000) / 1000; // about 1 cm
  return [round(p.x), round(p.y)];
}

// A sign is 21 px across, and 19 px longer with its reference. Places the reference on the side away
// from the station's middle where it can, and finds the zoom from which it covers no other sign.
const ICON = 10.5, REFERENCE = 19, FIRST = 14, LAST = 64;
type Sign = { x: number; y: number; ref?: string; side?: number; refFrom?: number };

function placeReferences(exits: Sign[], middle: number) {
  const right = (side?: number) => ICON + (side === 1 ? REFERENCE : 0);
  const left = (side?: number) => ICON + (side === -1 ? REFERENCE : 0);
  for (let scale = FIRST; scale <= LAST; scale++) {
    for (const e of exits) {
      if (!e.ref || e.refFrom) continue;
      const outward = e.x < middle ? -1 : 1;
      const side = [outward, -outward].find((side) => exits.every((o) => o === e ||
        Math.abs(o.y - e.y) * scale >= 2 * ICON ||
        (o.x - e.x) * scale >= right(side) + left(o.side) ||
        (e.x - o.x) * scale >= left(side) + right(o.side)));
      if (side) Object.assign(e, { side, refFrom: scale });
    }
  }
}

export function cityStations(source = stations()): string {
  const rows = source.map((s) => {
    const outline = s.outline.map(([lat, lon]) => at(lat!, lon!));
    const exits = s.exits.map((e) => {
      const [x, y] = at(e.lat, e.lon);
      return { x, y, landing: e.landing && at(e.landing[0]!, e.landing[1]!), ref: e.ref, lift: e.lift };
    });
    const xs = outline.map(([x]) => x);
    placeReferences(exits, (Math.min(...xs) + Math.max(...xs)) / 2);
    return JSON.stringify({ placeIds: s.placeIds, outline, exits });
  });
  return `[\n${rows.join(",\n")}\n]\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(new URL("../../shared/data/city-stations.json", import.meta.url), cityStations());
}
