import { liveFetch } from "../data/access";
import { type LatLon, type MapManifest, project } from "@tms/shared";
import { busAgency, type MapFilter, type RegionalAgency } from "../map/agencies";
import { type Drawn, drawnDepth } from "../map/extent";
import { POLL_MS } from "../map/sf-fleet";
import { REGIONAL_LIVE_SECONDS } from "./freshness";
import type { Placed } from "./layer";
import { screenAngleOf, viewFor } from "./place";

interface Report extends LatLon {
  id: string;
  line: string;
  bearing: number;
  time: number;
  destination?: string;
}

// The corridor planner has no regional trips. Keep this feed separate from
// its snapshot and project the original GPS coordinates onto the LiDAR art.
export interface RegionalBus extends Report {
  agency: RegionalAgency;
  cars: 1;
}
type Position = { x: number; y: number; screenAngle: number };
type Run = { bus: RegionalBus; at: Position; from?: Position; start: number; duration: number };

function position(run: Run, ms: number): Position {
  const { at, from, start, duration } = run;
  if (!from || ms >= start + duration) return at;
  const t = Math.max(0, (ms - start) / duration);
  const turn = (at.screenAngle - from.screenAngle + 540) % 360 - 180;
  return {
    x: from.x + t * (at.x - from.x), y: from.y + t * (at.y - from.y),
    screenAngle: (from.screenAngle + t * turn + 360) % 360,
  };
}

export class RegionalBuses {
  private runs = new Map<string, Run>();

  constructor(private manifest: MapManifest, private drawn: Drawn, private reduced: boolean) {}

  update(reports: Report[], ms: number) {
    const next = new Map<string, Run>();
    for (const report of reports) {
      if (!report || typeof report.line !== "string" || report.line.length <= 3 ||
        ![report.lat, report.lon, report.time, report.bearing].every(Number.isFinite)) continue;
      const agency = busAgency(report.line);
      if (agency === "muni" || typeof report.id !== "string" || !report.id.startsWith(agency + ":")) continue;
      const bus: RegionalBus = { ...report, agency, line: report.line.slice(3), cars: 1 };
      const point = project(this.manifest, bus);
      if (!(drawnDepth(this.drawn, point) > 0)) continue;
      const bearing = report.bearing * Math.PI / 180;
      const screenAngle = screenAngleOf(this.manifest, { e: Math.sin(bearing), n: Math.cos(bearing) });
      const at = { ...point, screenAngle };
      const prev = this.runs.get(bus.id);
      const run: Run = { bus, at, start: ms, duration: 0 };
      if (prev && !this.reduced && prev.bus.line === bus.line && prev.bus.destination === bus.destination) {
        const seconds = bus.time - prev.bus.time;
        if (seconds === 0 && at.x === prev.at.x && at.y === prev.at.y) {
          next.set(bus.id, { ...prev, bus });
          continue;
        }
        // Blend only nearby consecutive fixes. Never project past the last
        // known stop or animate a long chord through downtown buildings.
        const from = position(prev, ms);
        if (seconds > 0 && seconds <= 90 && Math.hypot(from.x - at.x, from.y - at.y) < 120 * this.manifest.pxPerMetre) {
          run.from = from;
          run.duration = Math.min(POLL_MS, seconds * 1000);
        }
      }
      next.set(bus.id, run);
    }
    this.runs = next;
  }

  *frame(hidden: ReadonlySet<MapFilter>, now: number, ms: number): Generator<Placed> {
    for (const run of this.runs.values()) {
      const vehicle = run.bus;
      const age = now - vehicle.time;
      if (age >= 600 || hidden.has(vehicle.agency)) continue;
      const p = position(run, ms);
      const presence = Math.min(1, drawnDepth(this.drawn, p) / (20 * this.manifest.pxPerMetre));
      if (presence <= 0) continue;
      yield {
        vehicle, presence, line: undefined, fresh: age < REGIONAL_LIVE_SECONDS ? "live" : "faded",
        placement: { ...p, level: "street", view: viewFor(p.screenAngle), lane: 0 },
      };
    }
  }

  // All SF polls its own feed. Do not run a second poll in the background.
  watch(app: HTMLElement) {
    let pending: AbortController | undefined;
    let timer: number | undefined;
    const poll = async () => {
      if (document.hidden || app.hasAttribute("data-sf")) return;
      const current = new AbortController();
      pending = current;
      try {
        const res = await liveFetch("/api/sf-vehicles?buses=regional", {
          cache: "no-store", signal: AbortSignal.any([current.signal, AbortSignal.timeout(10000)]),
        });
        if (res.ok) {
          const { vehicles } = await res.json();
          if (!current.signal.aborted && Array.isArray(vehicles)) this.update(vehicles, performance.now());
        }
      } catch { /* Keep the last report until expiry. */ }
      if (!current.signal.aborted) timer = window.setTimeout(poll, POLL_MS);
    };
    const sync = () => {
      pending?.abort();
      clearTimeout(timer);
      void poll();
    };
    app.addEventListener("coveragechange", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
  }
}
