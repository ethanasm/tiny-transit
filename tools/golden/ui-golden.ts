// Golden outputs of the page's planner logic (web/src/ui/), for the iPhone app's Swift ports:
// departures, the place list and search, result rows, the corridor strip, the following view and
// the Market Street slider maths. Part of `npm run golden`; see golden.ts.
import type { MapManifest, TripOption, TripPrediction } from "../../shared/src/contract";
import { tripOptions } from "../../shared/src/trips";
import { departureLabel, departures, placeInView } from "../../web/src/ui/departures";
import { describeVehicle } from "../../web/src/ui/describe";
import { ageText, clockTime } from "../../web/src/ui/format";
import { followModel, routeFor } from "../../web/src/ui/following";
import { bandsOf } from "../../web/src/map/extent";
import { buildCorridor, centrableRect, fitLabels, reachableRange, stepStation, worthShowing } from "../../web/src/ui/market";
import { placeBadges, placeList, rideMinutes, searchPlaces } from "../../web/src/ui/places";
import { modeChips, resultsNote, resultsTitle, rowModel, shortWhere, stopsBefore } from "../../web/src/ui/results";
import { spread } from "../../web/src/ui/spread";
import { buildStrip, shortName, stripX } from "../../web/src/ui/strip";
import { type Freshness, freshness } from "../../web/src/vehicles/freshness";
import type { Fixture } from "./golden";

/** JSON has no Infinity: write the range ends a camera does not constrain as null. */
const finite = (v: number) => (Number.isFinite(v) ? v : null);

function stations(f: Fixture): string[] {
  return f.staticData.places.filter((p) => p.station).map((p) => p.id);
}

/** Station pairs with options, both ways, plus a few street stops. */
function pairs(f: Fixture): [string, string][] {
  const st = stations(f);
  const out: [string, string][] = [];
  for (const a of st) for (const b of st) if (a !== b) out.push([a, b]);
  const streets = f.staticData.places.filter((p) => !p.station).map((p) => p.id).slice(0, 4);
  for (const s of streets) for (const b of st.slice(0, 3)) out.push([s, b], [b, s]);
  return out;
}

function departureCases(fx: Fixture[]) {
  const cases: unknown[] = [];
  for (const f of fx) {
    const t0 = f.snapshot.generatedAt;
    for (const p of f.staticData.places) {
      for (const dt of [0, 900]) {
        const rows = departures(f.snapshot, f.staticData, p.id, t0 + dt);
        cases.push({ fixture: f.name, placeId: p.id, now: t0 + dt, rows, labels: rows.map((r) => departureLabel(r, t0 + dt)) });
      }
    }
    cases.push({ fixture: f.name, placeId: "nowhere", now: t0, rows: departures(f.snapshot, f.staticData, "nowhere", t0), labels: [] });
    // Made-up runs for the rules two evening snapshots do not exercise. Each case carries its own trips.
    if (f.staticData.places.some((p) => p.id === "embarcadero-folsom")) {
      for (const c of madeUpDepartures(t0)) {
        const rows = departures({ ...f.snapshot, trips: c.trips }, f.staticData, c.placeId, t0);
        cases.push({ fixture: f.name, placeId: c.placeId, now: t0, trips: c.trips, rows, labels: rows.map((r) => departureLabel(r, t0)) });
      }
    }
  }
  return { cases };
}

function madeUpDepartures(t0: number): { placeId: string; trips: TripPrediction[] }[] {
  const run = (tripId: string, line: string, headsign: string, direction: TripPrediction["direction"], places: string[]): TripPrediction => ({
    tripId, agency: "muni", line, headsign, direction, vehicleId: null, vehicleOnTrip: false,
    stops: places.map((placeId, k) => ({ stopId: `made-up:${k}`, placeId, arrive: t0 + 60 + k * 120, depart: t0 + 60 + k * 120 })),
  });
  // A sign that is part of the place's name ends there: the N signed "Folsom".
  const folsom = run("folsom", "N", "Folsom", "inbound", ["embarcadero", "embarcadero-folsom"]);
  // The sign means the place with the most of its words: "Church + Duboce" is Duboce & Church, not Church.
  const j = run("j", "J", "Church + Duboce", "inbound", ["church", "duboce-church"]);
  // An empty sign names nowhere, so a run with nothing ahead is still listed.
  const unsigned = run("unsigned", "N", "", "outbound", ["powell"]);
  // Equal departure times preserve feed order across lines.
  const tie = [run("a", "K", "West Portal", "outbound", ["civic-center", "van-ness"]), run("b", "L", "Zoo", "outbound", ["civic-center", "van-ness", "church"])];
  // Identical signs in opposite directions or at different boarding stops stay separate.
  const same = run("same", "N", "Downtown", "inbound", ["powell", "montgomery"]);
  const other = run("other", "N", "Downtown", "inbound", ["powell", "montgomery"]);
  other.stops[0]!.stopId = "made-up:alternate";
  const reverse = run("reverse", "N", "Downtown", "outbound", ["powell", "civic-center"]);
  // A second stop in this same station is not a big station ahead: a K signed for Embarcadero is done at Powell.
  const twice = run("twice", "K", "Embarcadero Station", "inbound", ["powell", "powell"]);
  return [
    { placeId: "embarcadero", trips: [folsom] },
    { placeId: "embarcadero-folsom", trips: [folsom] },
    { placeId: "church", trips: [j] },
    { placeId: "duboce-church", trips: [j] },
    { placeId: "powell", trips: [unsigned] },
    { placeId: "civic-center", trips: tie },
    { placeId: "powell", trips: [twice] },
    { placeId: "powell", trips: [same, reverse, other] },
  ];
}

function placeInViewCases(fx: Fixture[]) {
  const cases: unknown[] = [];
  for (const f of fx) {
    const b = f.staticData.bounds;
    const places = f.staticData.places;
    for (let i = 0; i <= 12; i++) {
      for (let j = 0; j <= 6; j++) {
        const at = { lat: b.south + ((b.north - b.south) * i) / 12, lon: b.west + ((b.east - b.west) * j) / 6 };
        for (const current of [null, places[(i * 7 + j) % places.length]!]) {
          cases.push({ fixture: f.name, lat: at.lat, lon: at.lon, currentId: current?.id ?? null, placeId: placeInView(places, at, current)?.id ?? null });
        }
      }
    }
  }
  return { cases };
}

const QUERIES = ["16", "van", "market 4", "church", "pow", "st", "", "  ", "x", "Civic C", "16th st", "duboce p", "&", "market & 3rd"];

function placeCases(fx: Fixture[], ms: Record<string, MapManifest>) {
  const pair: [Fixture, string][] = [
    [fx[0]!, "corridor"],
    [fx[1]!, "placeholder"],
  ];
  return {
    cases: pair.map(([f, manifest]) => {
      const list = placeList(f.staticData, ms[manifest]!);
      const t0 = f.snapshot.generatedAt;
      return {
        fixture: f.name,
        manifest,
        market: list.market.map((l) => ({ id: l.place.id, s: l.s })),
        off: list.off.map((l) => ({ id: l.place.id, s: finite(l.s) })),
        badges: Object.fromEntries(f.staticData.places.map((p) => [p.id, placeBadges(p, f.staticData.lines)])),
        search: QUERIES.map((q) => ({ query: q, ids: searchPlaces(q, f.staticData.places).map((p) => p.id) })),
        ride: stations(f).map((id) => ({ originId: id, now: t0, minutes: Object.fromEntries(rideMinutes(f.snapshot, id, t0)) })),
      };
    }),
  };
}

const WHERES = [
  "",
  "At the platform at Powell",
  "At the stop at Market & 4th / Stockton",
  "In the tunnel, between Montgomery and Powell",
  "On the street, between Castro and Church",
  "In the tunnel, 1.2 km from Powell",
  "On the street, 120 m from Market & 5th",
  "In the tunnel",
  "Off the top of the map",
];
const FRESH: (Freshness | null)[] = [null, "live", "estimated", "faded"];

/** The vehicle card's sentence for every recorded vehicle, on the made-up map that holds the whole corridor. */
function describedCases(fx: Fixture[], ms: Record<string, MapManifest>) {
  const f = fx[0]!;
  const m = ms.corridor!;
  return f.snapshot.vehicles.map((v) => ({ fixture: f.name, manifest: "corridor", vehicleId: v.id, text: describeVehicle(v, null, f.staticData, m) }));
}

function resultCases(fx: Fixture[]) {
  const rows: unknown[] = [];
  const lists: unknown[] = [];
  for (const f of fx) {
    const t0 = f.snapshot.generatedAt;
    const lines = new Map(f.staticData.lines.map((l) => [`${l.agency}:${l.line}`, l]));
    let k = 0;
    for (const [a, b] of pairs(f)) {
      const options = tripOptions(f.snapshot, f.staticData, a, b, t0);
      if (options.length === 0) continue;
      for (const o of options) {
        const trip = f.snapshot.trips.find((t) => t.tripId === o.tripId) ?? null;
        const stopsAway = trip ? stopsBefore(trip, o.boardStopId, t0) : null;
        const input = { line: lines.get(`${o.agency}:${o.line}`), fresh: FRESH[k % 4]!, where: WHERES[k % WHERES.length]!, fixAge: (k * 17) % 400, stopsAway, now: t0 + ((k * 31) % 200) };
        k++;
        rows.push({ fixture: f.name, option: o, fresh: input.fresh, where: input.where, fixAge: input.fixAge, stopsAway, now: input.now, row: rowModel(o, input) });
      }
      const name = f.staticData.places.find((p) => p.id === b)!.name;
      const modes = options.map((o) => ({ mode: lines.get(`${o.agency}:${o.line}`)?.mode ?? (o.agency === "bart" ? "bart" : "other") }));
      lists.push({
        fixture: f.name,
        origin: a,
        dest: b,
        title: resultsTitle(options.length, name),
        note: resultsNote(options, null, "Powell"),
        noteWalk: resultsNote(options, 4, "Powell"),
        modes: modes.map((m) => m.mode),
        chips: modeChips(modes as never),
      });
    }
  }
  const short = WHERES.flatMap((w) => [null, 0, 1, 3].map((n) => ({ where: w, stopsAway: n, text: shortWhere(w, n) })));
  const before: unknown[] = [];
  for (const f of fx) {
    const t0 = f.snapshot.generatedAt;
    for (const t of f.snapshot.trips.slice(0, 80)) {
      for (const s of t.stops) before.push({ fixture: f.name, tripId: t.tripId, stopId: s.stopId, now: t0, count: stopsBefore(t, s.stopId, t0) });
    }
  }
  const times = [0, 59, 61, 3599, 3601, 43_200, 86_399].map((dt) => fx[0]!.snapshot.generatedAt + dt);
  return {
    rows,
    lists,
    shortWhere: short,
    stopsBefore: before,
    clock: times.map((t) => ({ t, text: clockTime(t) })),
    age: [-5, 0, 3, 7, 14, 52, 58, 59, 60, 61, 119, 120, 3600].map((s) => ({ seconds: s, text: ageText(s) })),
  };
}

function stripCases(fx: Fixture[], ms: Record<string, MapManifest>) {
  const pair: [Fixture, string][] = [
    [fx[0]!, "corridor"],
    [fx[1]!, "placeholder"],
  ];
  const cases: unknown[] = [];
  for (const [f, manifest] of pair) {
    const m = ms[manifest]!;
    const t0 = f.snapshot.generatedAt;
    for (const [a, b] of pairs(f)) {
      const refs = new Map<string, TripOption>();
      for (const o of tripOptions(f.snapshot, f.staticData, a, b, t0)) refs.set(`${o.agency}:${o.line}`, o);
      for (const o of refs.values()) {
        const s = buildStrip(f.staticData, m, o, a, b);
        cases.push({
          fixture: f.name,
          manifest,
          agency: o.agency,
          line: o.line,
          origin: a,
          dest: b,
          strip: s && { key: s.key, stops: s.stops, span: s.span, at: s.at },
          // Its own line's vehicles, and a few others to check the snap distance.
          tokens: s
            ? f.snapshot.vehicles
                .filter((v, i) => (v.agency === o.agency && v.line === o.line) || i % 25 === cases.length % 25)
                .map((v) => ({ vehicleId: v.id, at: stripX(s, v, m) }))
            : [],
        });
      }
    }
  }
  const names = fx[0]!.staticData.places.map((p) => ({ name: p.name, short: shortName(p.name) }));
  const spreads = [
    { xs: [10, 12, 14], gap: 6, lo: 0, hi: 100, widths: null },
    { xs: [95, 96, 99], gap: 6, lo: 0, hi: 100, widths: [20, 30, 20] },
    { xs: [0, 50, 51, 100], gap: 4, lo: 0, hi: 320, widths: [24, 44, 24, 24] },
    { xs: [30], gap: 6, lo: 0, hi: 100, widths: [40] },
    { xs: [], gap: 6, lo: 0, hi: 100, widths: null },
  ].map((c) => ({ ...c, out: spread(c.xs, c.gap, c.lo, c.hi, c.widths ?? undefined) }));
  return { cases, names, spreads };
}

/** Trips to follow on the real corridor: Metro and BART on Market, BART down Mission, the N past the portal. */
const FOLLOW_PAIRS: [string, string][] = [
  ["embarcadero", "civic-center"],
  ["powell", "16th-st-mission"],
  ["16th-st-mission", "montgomery"],
  ["montgomery", "powell"],
  ["embarcadero-brannan", "powell"],
];

function followCases(fx: Fixture[]) {
  const cases: unknown[] = [];
  for (const f of fx) {
    const t0 = f.snapshot.generatedAt;
    const lines = new Map(f.staticData.lines.map((l) => [`${l.agency}:${l.line}`, l]));
    const st = stations(f);
    // On the corridor the pairs are named, so adding a station does not swap BART trips for others.
    const named = FOLLOW_PAIRS.filter(([a, b]) => st.includes(a) && st.includes(b));
    const chosen: [string, string][] = named.length === FOLLOW_PAIRS.length ? named : st.length >= 4 ? [
      [st[0]!, st[3]!],
      [st[2]!, st[st.length - 1]!],
      [st[st.length - 1]!, st[1]!],
      [st[1]!, st[2]!],
    ] : pairs(f).slice(0, 4);
    for (const [a, b] of chosen) {
      for (const o of tripOptions(f.snapshot, f.staticData, a, b, t0)) {
        const trip = f.snapshot.trips.find((t) => t.tripId === o.tripId) ?? null;
        const route = routeFor(o, trip, f.staticData);
        const vehicle = o.vehicleId ? f.snapshot.vehicles.find((v) => v.id === o.vehicleId) : undefined;
        for (const now of [t0, t0 + 100, o.boardAt + 45, (o.boardAt + o.arriveAt) / 2, o.arriveAt + 40]) {
          for (const keepTrip of [true, false]) {
            // After it leaves your stop, the feed drops the stops behind it.
            const live = keepTrip && trip ? { ...trip, stops: trip.stops.filter((s) => s.depart >= now - 1) } : null;
            const fresh = vehicle ? freshness(vehicle, now) : null;
            const model = followModel({ option: o, route }, { staticData: f.staticData, line: lines.get(`${o.agency}:${o.line}`), trip: live, vehicle, fresh, now });
            cases.push({ fixture: f.name, option: o, route, keepTrip, now, model });
          }
        }
      }
    }
  }
  return { cases };
}

/**
 * A T inside the map's rectangle, for cameras held to a drawn part: a body left of the middle that
 * starts a little way down, then nearly the full width at the foot, stopping short of the bottom.
 */
const tee = (m: MapManifest) => [
  { x0: m.width * 0.2, y0: m.height * 0.03, x1: m.width * 0.62, y1: m.height * 0.85 },
  { x0: m.width * 0.05, y0: m.height * 0.85, x1: m.width, y1: m.height * 0.96 },
];

function cam(m: MapManifest, scale: number, width: number, height: number, top: number, bottom: number, at: { x: number; y: number }, onTee = false) {
  // A plain camera centred on `at` in the open middle, as the web Camera would hold it.
  const mid = { x: width / 2, y: (top + height - bottom) / 2 };
  const ox = mid.x - at.x * scale;
  const oy = mid.y - at.y * scale;
  return {
    scale,
    width,
    height,
    insets: { top, bottom },
    bands: bandsOf(onTee ? tee(m) : null, m.width, m.height),
    openMiddle: () => mid,
    toImage: (s: { x: number; y: number }) => ({ x: (s.x - ox) / scale, y: (s.y - oy) / scale }),
  };
}

function corridorCases(fx: Fixture[], ms: Record<string, MapManifest>) {
  const pair: [Fixture, string][] = [
    [fx[0]!, "corridor"],
    [fx[1]!, "placeholder"],
  ];
  return {
    cases: pair.map(([f, manifest]) => {
      const m = ms[manifest]!;
      const c = buildCorridor(f.staticData, m);
      if (!c) return { fixture: f.name, manifest, corridor: null };
      const cameras = [
        [0.5, 390, 844, 100, 300],
        [1, 390, 844, 100, 300],
        [2, 390, 844, 120, 420],
        [0.3, 1280, 800, 0, 0],
        [1.5, 669, 951, 90, 0],
        // On the short map: travel enough to keep a slider that is showing but not to bring one in, then too little for either.
        [0.342, 390, 844, 100, 300],
        [0.311, 390, 844, 100, 300],
        // On a T-shaped drawn part (the last 1): the body's sides hold the camera where the whole map's would not.
        [1, 390, 844, 100, 300, 1],
        [0.6, 1280, 800, 0, 0, 1],
        [0.5, 390, 844, 100, 300, 1],
        [0.6, 1280, 800, 60, 300, 1], // wide enough for the body's sides to hold it, with a sheet up
      ].map(([scale, w, h, top, bottom, onTee]) => {
        const k = cam(m, scale!, w!, h!, top!, bottom!, c.track.pointAt(c.track.length / 2), !!onTee);
        const r = centrableRect(k);
        const range = reachableRange(c, k);
        return {
          scale,
          width: w,
          height: h,
          top,
          bottom,
          bands: k.bands.map((b) => [b.x0, b.y0, b.x1, b.y1]),
          rect: { x0: finite(r.x0), y0: finite(r.y0), x1: finite(r.x1), y1: finite(r.y1) },
          range,
          // Whether the slider shows at this zoom: coming into view, and staying once shown.
          worth: { hidden: worthShowing(range, k, false), shown: worthShowing(range, k, true) },
          // From the ends and the middle, and from 1 px either side of each station inside the range:
          // within the step's slack, so the step skips the station it is already at.
          steps: range
            ? [range.lo, (range.lo + range.hi) / 2, range.hi, ...c.stations.filter((st) => st.s > range.lo + 3 && st.s < range.hi - 3).flatMap((st) => [st.s - 1, st.s + 1])].flatMap((s) =>
                [1, -1].map((dir) => ({ s, dir, to: stepStation(c.stations, range, s, dir as 1 | -1) })),
              )
            : [],
        };
      });
      const probes = [0.1, 0.3, 0.5, 0.7, 0.9].map((u) => {
        const p = { x: m.width * u, y: m.height * (1 - u) };
        return { x: p.x, y: p.y, ...c.track.locate(p) };
      });
      return {
        fixture: f.name,
        manifest,
        corridor: { pts: c.pts, cum: c.cum, length: c.track.length, stations: c.stations },
        points: [0, 0.25, 0.5, 0.75, 1].map((u) => ({ s: c.track.length * u, p: c.track.pointAt(c.track.length * u) })),
        probes,
        cameras,
        labels: [8, 24, 60].map((gap) => ({ gap, shown: [...fitLabels(c.stations.map((st, i) => ({ id: st.id, y: 20 + i * 22 })), gap)].sort() })),
      };
    }),
  };
}

export function uiGolden(fx: Fixture[], ms: Record<string, MapManifest>): Record<string, unknown> {
  return {
    "departures.json": { ...departureCases(fx), inView: placeInViewCases(fx).cases },
    "places.json": placeCases(fx, ms),
    "results.json": { ...resultCases(fx), described: describedCases(fx, ms) },
    "strip.json": stripCases(fx, ms),
    "following.json": followCases(fx),
    "corridor.json": corridorCases(fx, ms),
  };
}

