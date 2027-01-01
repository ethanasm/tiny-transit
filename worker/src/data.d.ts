// The generated data files, typed by the contract rather than inferred from their contents.
declare module "*/shared/data/static.json" {
  const data: import("../../shared/src/contract").StaticData;
  export default data;
}
declare module "*/shared/data/trip-index.json" {
  const data: import("../../shared/src/lines").TripIndex;
  export default data;
}
declare module "*/web/public/sf/rail.json" {
  const data: {
    routes: { line: string; agency: string; directions: number[]; paths: number[][][] }[];
    stops: { name: string; x: number; y: number; lines: string[]; bart?: string }[];
  };
  export default data;
}
declare module "*/sf-elevation.json" {
  const grid: { cols: number; rows: number; values: number[] };
  export default grid;
}
declare module "*/web/public/sf/bus.json" {
  const data: { routes: { line: string; name: string; directions: number[]; paths: number[][][]; stops?: { name: string; direction: number; variant?: boolean }[] }[] };
  export default data;
}
declare module "*/sf-headsigns.json" {
  const data: {
    routes: Record<string, string[]>;
    exceptions: Record<string, string>;
    caltrain: Record<string, string>;
  };
  export default data;
}
declare module "*/caltrain-departures.json" {
  const data: { feed: string; until: string; trains: Record<string, [number, number]> };
  export default data;
}
declare module "*/muni-schedule.json" {
  const data: import("./muni-schedule").ScheduleData;
  export default data;
}
declare module "*/sf-bus-stops.json" {
  const codes: Record<string, string[]>;
  export default codes;
}
declare module "*/sf-muni-stops.json" {
  const names: Record<string, string>;
  export default names;
}
declare module "*/tools/gtfs/feeds.json" {
  const feeds: Record<"SF" | "BA" | "CT" | "GG" | "SM", { through: string }>;
  export default feeds;
}
// The walking map and stations of the trip planner.
declare module "*/data/city-network.json" {
  const data: {
    grid: { cols: number; rows: number; values: number[] };
    rail: {
      routes: { line: string; agency: string; mode: string; color: string; paths: number[][][]; directions: number[] }[];
      stops: { name: string; x: number; y: number; lines: string[] }[];
      labels: { name: string; x: number; y: number }[];
    };
  };
  export default data;
}
declare module "*/data/city-stations.json" {
  const data: { exits: { x: number; y: number; lift?: boolean }[] }[];
  export default data;
}
