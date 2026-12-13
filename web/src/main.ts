import type { LatLon, LineInfo, MapManifest, Place, Snapshot, StaticData, TripOption, Vehicle } from "@tms/shared";
import { metresBetween, project } from "@tms/shared";
import { type Status, replayFixture, startPolling } from "./data/client";
import { serverNow } from "./data/clock";
import { tripOptions } from "./data/logic";
import { fixtureData, liveStatic } from "./data/sources";
import { MapView, type Pt } from "./map/view";
import { describeWhere, minutesUntil } from "./ui/describe";
import { mapKey } from "./ui/key";
import { locate, resolveOrigin } from "./ui/locate";
import { openPicker, type Step } from "./ui/picker";
import { marketScrubber } from "./ui/scrubber";
import { type Row, Sheet } from "./ui/sheet";
import { MotionClock } from "./motion/clock";
import { Fleet } from "./motion/fleet";
import { freshness } from "./vehicles/freshness";
import { type Placed, TunnelBand, drawPlaceLabels, drawVehicles, modeOf } from "./vehicles/layer";
import { Tracks } from "./vehicles/place";
import { loadSprites } from "./vehicles/sprites";

const params = new URLSearchParams(location.search);
const WALK_M_PER_MIN = 80;
const POLL_MS = 15_000;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

interface State {
  origin: Place | null;
  dest: Place | null;
  originNote: string | null;
  selectedTripId: string | null;
  selectedVehicleId: string | null;
  following: boolean;
  /** True until a new selection has been brought to the middle of the screen. */
  recentre: boolean;
  me: LatLon | null;
}

async function start(): Promise<void> {
  const app = document.getElementById("app")!;
  const manifest = (await (await fetch(`${import.meta.env.BASE_URL}map/manifest.json`)).json()) as MapManifest;
  const fixture = params.get("fixture");
  const fx = fixture ? await fixtureData(fixture) : null;
  const staticData: StaticData = fx ? fx.staticData : await liveStatic("/api/static");
  const sprites = await loadSprites();
  const placeById = (id: string | null) => staticData.places.find((p) => p.id === id) ?? null;
  const lines = new Map<string, LineInfo>(staticData.lines.map((l) => [`${l.agency}:${l.line}`, l]));
  const lineOf = (o: { agency: string; line: string }) => lines.get(`${o.agency}:${o.line}`);

  let snap: Snapshot = { generatedAt: 0, vehicles: [], trips: [], stale: { muni: false, bart: false }, fetchedAt: { muniPositions: null, muniTrips: null, bart: null } };
  let status: Status = "ok";

  const me = params.get("me")?.split(",").map(Number);
  const state: State = {
    origin: placeById(params.get("from")),
    dest: placeById(params.get("to")),
    originNote: null,
    selectedTripId: null,
    selectedVehicleId: null,
    following: false,
    recentre: false,
    me: me && me.length === 2 && me.every(Number.isFinite) ? { lat: me[0]!, lon: me[1]! } : null,
  };

  // ---------- page furniture ----------
  const top = document.createElement("div");
  top.className = "top";
  const fromBtn = document.createElement("button");
  fromBtn.type = "button";
  fromBtn.className = "seg";
  const arrow = document.createElement("span");
  arrow.className = "arrow";
  arrow.textContent = "→";
  arrow.setAttribute("aria-hidden", "true");
  const toBtn = document.createElement("button");
  toBtn.type = "button";
  toBtn.className = "seg";
  const change = document.createElement("button");
  change.type = "button";
  change.className = "change";
  change.textContent = "change";
  top.append(fromBtn, arrow, toBtn, change);
  const key = mapKey(app);
  const note = document.createElement("div");
  note.className = "note";
  note.setAttribute("role", "status");
  note.hidden = true;
  app.append(top, key, note);

  const canvas = document.getElementById("map") as HTMLCanvasElement;
  const view = new MapView(canvas, manifest);
  view.zoomAt(0.8 / view.scale, 0, 0);

  const sheet = new Sheet(app, { onPick: pickTrip, onEmptyAction: () => choose(state.origin ? "to" : "from") });
  // The top bar and the sheet cover the map: the map may slide under them, and "the middle of the
  // screen" means the middle of what they leave open.
  const fitInsets = () => {
    const h = sheet.root.offsetHeight;
    document.body.style.setProperty("--sheet-h", `${h}px`);
    view.camera.insets = { top: top.offsetTop + top.offsetHeight, bottom: h };
    view.panBy(0, 0);
  };
  const ro = new ResizeObserver(fitInsets);
  ro.observe(sheet.root);
  ro.observe(top);

  // With no origin yet, open on the station nearest the middle of the art, so Market is in view.
  const middle = { x: manifest.width / 2, y: manifest.height / 2 };
  const nearMiddle = staticData.places
    .filter((p) => p.station)
    .map((p) => ({ p, d: Math.hypot(project(manifest, p).x - middle.x, project(manifest, p).y - middle.y) }))
    .sort((a, b) => a.d - b.d)[0]?.p;
  const centreOnPlace = (p: Place | null) => {
    const target = p ?? nearMiddle;
    view.centreOn(target ? project(manifest, target) : middle);
  };
  centreOnPlace(state.origin);

  function choose(step: Step, thenTo = true): void {
    openPicker(app, {
      step,
      places: staticData.places,
      from: state.origin,
      to: state.dest,
      note: state.originNote,
      onUseLocation: "geolocation" in navigator ? () => void useLocation() : null,
      thenTo,
      onDone: (from, to) => {
        const moved = from.id !== state.origin?.id;
        state.origin = from;
        state.dest = to;
        state.originNote = null;
        clearSelection();
        if (moved) centreOnPlace(from);
        updateUrl();
      },
    });
  }
  fromBtn.addEventListener("click", () => choose("from", !state.dest));
  toBtn.addEventListener("click", () => choose("to"));
  change.addEventListener("click", () => choose("from"));

  async function useLocation(): Promise<void> {
    const geo = await locate();
    if ("coords" in geo) state.me = { lat: geo.coords.latitude, lon: geo.coords.longitude };
    const r = resolveOrigin(geo, staticData);
    if ("place" in r) {
      state.origin = r.place;
      state.originNote = null;
      centreOnPlace(r.place);
      updateUrl();
    } else {
      state.originNote =
        r.fallback === "denied" ? "Location is off, so choose where you are starting." : "You are not near any of these places, so choose where you are starting.";
    }
  }

  function updateUrl(): void {
    const q = new URLSearchParams(location.search);
    if (state.origin) q.set("from", state.origin.id);
    else q.delete("from");
    if (state.dest) q.set("to", state.dest.id);
    else q.delete("to");
    history.replaceState(null, "", `${location.pathname}?${q}`);
  }

  function clearSelection(): void {
    state.selectedTripId = null;
    state.selectedVehicleId = null;
    state.following = false;
  }

  let options: TripOption[] = [];
  function pickTrip(tripId: string): void {
    const o = options.find((x) => x.tripId === tripId);
    if (!o) return;
    state.selectedTripId = tripId;
    // An assigned option has no vehicle on this run to show: select the row, highlight nothing.
    const vid = o.status === "assigned" ? null : o.vehicleId;
    state.selectedVehicleId = vid && snap.vehicles.some((v) => v.id === vid) ? vid : null;
    state.following = state.selectedVehicleId !== null;
    state.recentre = state.following;
    document.body.dataset.highlight = state.selectedVehicleId ?? "";
  }
  document.body.dataset.highlight = "";

  const stopFollowing = () => {
    state.following = false;
    state.recentre = false;
  };
  view.onUserMove = stopFollowing;
  marketScrubber(app, view, staticData, manifest, { reducedMotion, onUse: stopFollowing });

  // ---------- per-frame vehicle state ----------
  // Each vehicle runs along its line's track (built once here), following its fix and its trip's
  // predicted stops; see motion/. Animation time never runs backwards across a snapshot re-sync.
  const fleet = new Fleet(new Tracks(staticData, manifest), manifest, { modeOf: (v) => modeOf(v, lineOf(v)), reducedMotion });
  const motionClock = new MotionClock(serverNow);
  let placed: Placed[] = [];
  const moved = new Map<string, Vehicle>();
  function step(t: number): void {
    placed = [];
    moved.clear();
    // Every vehicle in the feed keeps a position for the trip rows, including ones the fleet
    // doesn't draw (off the map, hidden, or on no track); drawn ones are replaced below.
    for (const v of snap.vehicles) moved.set(v.id, v);
    for (const item of fleet.frame(t)) {
      moved.set(item.vehicle.id, item.vehicle);
      placed.push({ ...item, fresh: freshness(item.vehicle, t), line: lineOf(item.vehicle) });
    }
  }

  function follow(): void {
    if (!state.following || !state.selectedVehicleId) return;
    const v = moved.get(state.selectedVehicleId);
    if (!v) return;
    const p = placed.find((x) => x.vehicle.id === v.id)?.placement ?? project(manifest, v);
    const s = view.toScreen(p);
    const mid = view.camera.openMiddle();
    const dx = mid.x - s.x;
    const dy = mid.y - s.y;
    const openH = view.camera.height - view.camera.insets.bottom;
    const outside = Math.abs(dx) > view.camera.width * 0.3 || Math.abs(dy) > openH * 0.3;
    if (!state.recentre && !outside) return;
    if (reducedMotion) view.panBy(dx, dy);
    else view.panBy(dx * 0.12, dy * 0.12);
    const after = view.toScreen(p);
    if (Math.hypot(after.x - s.x, after.y - s.y) < 0.3) state.recentre = false; // arrived, or held by the map edge
  }

  view.onTap = (pt: Pt) => {
    let best: { id: string; d: number } | null = null;
    for (const item of placed) {
      const s = view.toScreen(item.placement);
      const d = Math.hypot(s.x - pt.x, s.y - pt.y);
      if (d < 36 && (!best || d < best.d)) best = { id: item.vehicle.id, d };
    }
    if (!best) return;
    const o = options.find((x) => x.vehicleId === best!.id && x.status !== "assigned");
    if (o) pickTrip(o.tripId);
    else {
      state.selectedTripId = null;
      state.selectedVehicleId = best.id;
      state.following = true;
      state.recentre = true;
      document.body.dataset.highlight = best.id;
    }
  };

  const tunnel = new TunnelBand(manifest, staticData);
  view.onFrame((ctx) => {
    step(motionClock.now());
    follow();
    tunnel.draw(ctx, view);
  });
  view.onFrame((ctx) => {
    const sel = state.selectedVehicleId;
    const o = options.find((x) => x.tripId === state.selectedTripId);
    const shown = sel ? placed.find((p) => p.vehicle.id === sel) : undefined;
    const callout = sel && o && o.vehicleId === sel ? { vehicleId: sel, text: yoursText(minutesUntil(o.boardAt, serverNow()), shown) } : null;
    drawVehicles(ctx, view, placed, sel, sprites, callout);
    drawPlaceLabels(ctx, view, staticData);
    drawMe(ctx);
  });

  function yoursText(min: number, shown: Placed | undefined): string {
    const when = min === 0 ? "Yours · now" : `Yours · ${min} min`;
    // A faded vehicle may have moved on: say how old its position is, where the eye already is.
    if (shown?.fresh !== "faded") return when;
    return `${when} · seen ${minutesUntil(serverNow(), shown.vehicle.fixTime)} min ago`;
  }

  function drawMe(ctx: CanvasRenderingContext2D): void {
    if (!state.me) return;
    const p = project(manifest, state.me);
    if (p.x < 0 || p.y < 0 || p.x > manifest.width || p.y > manifest.height) return;
    const s = view.toScreen(p);
    ctx.save();
    ctx.beginPath();
    ctx.arc(s.x, s.y, 16, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(26,115,255,0.22)";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
    ctx.fillStyle = "#1a73ff";
    ctx.shadowColor = "rgba(0,0,0,0.5)";
    ctx.shadowBlur = 4;
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.restore();
  }

  // ---------- the sheet and top bar, refreshed twice a second ----------
  function refresh(): void {
    const now = serverNow();
    step(motionClock.now()); // the sheet must not depend on animation frames, which stop in a hidden tab
    fromBtn.textContent = state.origin?.name ?? "Choose start";
    fromBtn.classList.toggle("unset", !state.origin);
    toBtn.textContent = state.dest?.name ?? "Where to?";
    toBtn.classList.toggle("unset", !state.dest);
    if (!state.origin || !state.dest) {
      options = [];
      sheet.render({
        title: state.origin ? `From ${state.origin.name}` : "Where are you going?",
        subtitle: "",
        rows: [],
        selectedTripId: null,
        following: false,
        empty: { text: state.originNote ?? "Pick two places on Market Street to see which vehicle to board.", action: state.origin ? "Choose where you are going" : "Choose places" },
      });
      return;
    }
    if (snap.generatedAt === 0) {
      options = [];
      sheet.render({
        title: `${state.origin.name} to ${state.dest.name}`,
        subtitle: "",
        rows: [],
        selectedTripId: null,
        following: false,
        empty: { text: status === "reconnecting" ? "Live data is not reaching the page. It will keep trying." : "Getting live vehicles…" },
      });
      return;
    }
    options = tripOptions(snap, staticData, state.origin.id, state.dest.id, now);
    const shown = options.slice(0, 4);
    const rows: Row[] = shown.map((o) => ({
      option: o,
      line: lineOf(o),
      minutes: minutesUntil(o.boardAt, now),
      where: describeWhere(o, o.vehicleId ? moved.get(o.vehicleId) : undefined, staticData, manifest),
    }));
    let subtitle = options.length === 1 ? "1 way right now" : `${options.length} ways right now`;
    if (state.me) {
      const walk = Math.max(1, Math.round(metresBetween(state.me, state.origin) / WALK_M_PER_MIN));
      subtitle += ` · you are ${walk} min from ${state.origin.name}`;
    }
    sheet.render({
      title: `${state.origin.name} to ${state.dest.name}`,
      subtitle,
      rows,
      selectedTripId: state.selectedTripId,
      following: state.following,
      empty: rows.length ? null : { text: `No direct trips from ${state.origin.name} to ${state.dest.name} right now.` },
    });
  }
  function showNote(): void {
    const text =
      status === "reconnecting"
        ? "Reconnecting…"
        : snap.stale.muni && snap.stale.bart
          ? "Muni and BART data are behind"
          : snap.stale.muni
            ? "Muni data is behind"
            : snap.stale.bart
              ? "BART data is behind"
              : "";
    note.textContent = text;
    note.hidden = !text;
  }

  refresh();
  setInterval(refresh, 500);
  startPolling(
    (s) => {
      snap = s;
      fleet.update(s);
      showNote();
      refresh();
    },
    {
      url: "/api/snapshot",
      everyMs: POLL_MS,
      load: fx ? replayFixture(fx.snapshot, { startAt: Number(params.get("at") ?? 0) }) : undefined,
      onStatus: (s) => {
        status = s;
        showNote();
        refresh();
      },
    },
  );

  if (!state.origin) void useLocation();
}

void start();
