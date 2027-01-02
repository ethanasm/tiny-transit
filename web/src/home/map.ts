// The home's map: the whole network over the art, or the open stop's lines over a quiet one, with a few markers.
import type { LineSelection } from "@tms/shared";
import type { Point } from "@tms/shared/city-planner";
import { type MapFilter, cityFilter } from "../map/agencies";
import { type BusNetwork, type Fix, type Network, type Stop, FULL_SPRITES, SF_ART, VEHICLE_DETAIL, clamp, isStreetRail, streetRailFrom } from "../map/sf";
import { type Box as Covered, CityArt, RailLayer, clipCity } from "../map/sf-draw";
import { type CityFleet, type LineLookup, lineBadge } from "../map/sf-fleet";
import { CityStations } from "../map/sf-stations";
import { marketLanes } from "../map/sf-tracks";
import { CityVehicles } from "../map/sf-vehicles";
import { loadSprites } from "../vehicles/sprites";
import { shortSign } from "../ui/departures";
import { badgeShape } from "../ui/format";
import { HomeCamera } from "./camera";
import { COLORS } from "./colors";
import { gestures } from "./gestures";
import { esc, icon, put } from "./html";
import { type Journey, type Path, type Route, arrowsAlong, middleOf, spaced } from "./routes";
import type { Way } from "./times";

/** What the map shows now. */
export interface Scene {
  routes: Route[];
  /** The open stop. Its marker opens both ways from it. */
  pin?: { at: Point; way: Way | "both"; label: string };
  /** The routes have arrows on them, as only one way is open. */
  oneWay: boolean;
  /** With a stop open, those that are coming to it, and no others. Without one, every vehicle shows. */
  vehicles: string[];
  /** The next one of each line and way. */
  next?: string[];
  /** The trip under way, in place of an open stop's lines. */
  journey?: Journey;
  /** Where the rider is, and the stop that their dot opens. */
  me?: { at: Point; label: string };
  /** The one vehicle that shows, by its id. With `follow` the map stays on it. */
  only?: { id: string; line: string; follow: boolean };
  /** The middle of the map is being chosen as a place to start from. */
  choosing?: boolean;
}
interface Target { fix?: Fix; stop?: Stop }
export const NOTHING: Scene = { routes: [], oneWay: false, vehicles: [] };

/** Edges and rings. */
const INK = "#193659";
/** What the lines have at their edges on the night map, as on the iPhone. */
const NIGHT = "#0e1b2c";
const TRACK = { metro: "#067865", f: "#bd7305", bart: "#263e69", train: "#c64242", cable: "#7c6146" } as const;
type Box = [number, number, number, number];
type Name = [number, number, string, "park"?];
const WIDE_NAMES: Name[] = [
  [436, 368, "Richmond"], [310, 658, "Sunset"], [949, 679, "Mission"], [464, 493, "Golden Gate Park", "park"], [899, 373, "Downtown"],
  [539, 300, "Presidio", "park"], [953, 270, "North Beach"], [620, 722, "Twin Peaks"], [759, 640, "Castro"], [1123, 782, "Bayview"],
  [509, 862, "Parkside"], [1238, 120, "Treasure Island"], [783, 320, "Pacific Heights"], [1037, 575, "Mission Bay"],
  [666, 918, "Balboa Park", "park"], [966, 911, "Portola"], [387, 934, "Lake Merced", "park"],
];
const HOME_NAMES: Name[] = [[440, 368, "Richmond"], [300, 662, "Sunset"], [945, 680, "Mission"], [510, 489, "Golden Gate Park"], [838, 378, "Downtown"]];
const STOP_NAMES: Name[] = [[488, 345, "Richmond"], [935, 718, "Mission"], [505, 865, "Parkside"]];

export class HomeMap {
  readonly camera = new HomeCamera();
  scene: Scene = NOTHING;
  /** The services that the rider has switched off. */
  hidden: ReadonlySet<MapFilter> = new Set();
  names = true;
  night = false;
  private readonly art = new CityArt(() => this.queue());
  private readonly canvases: [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement];
  private readonly marks: HTMLElement;
  private readonly live: HTMLCanvasElement;
  private vehicles?: CityVehicles;
  /** The names and dots of stops, under the vehicles and under the markers. */
  private readonly stops: HTMLCanvasElement;
  private readonly lines: RailLayer;
  private readonly stations = new CityStations();
  /** When the names are to make room again for vehicles that move. */
  private nextLayout = 0;
  /** What the vehicles keep clear of. */
  private covered: Covered[] = [];
  private gliding = 0;
  private queued = false;
  private beside = false;
  private wide = false;
  /** The whole trip shows, and goes on doing so as the page changes shape, until the rider moves the map. */
  framed = false;

  /** Nothing glides: the device asks for that, or the rider here. */
  still = () => false;

  /** `fleet` says where vehicles are; `now` is the server's time. `press` is told of the vehicle or the stop that was pressed. */
  constructor(private readonly root: HTMLElement, private readonly network: Network, private readonly fleet: CityFleet,
    private fixes: () => readonly Fix[], private now: () => number, private moved: (panned: boolean) => void, private readonly press?: { vehicle: (id: string) => void; stop: (stop: Stop) => void }) {
    this.canvases = [root.querySelector(".h-art")!, root.querySelector(".h-net")!, root.querySelector(".h-lines")!];
    this.marks = root.querySelector(".h-marks")!;
    this.live = document.createElement("canvas");
    this.live.className = "h-live";
    this.live.setAttribute("aria-hidden", "true");
    this.stops = document.createElement("canvas");
    this.stops.className = "h-stops";
    this.stops.setAttribute("aria-hidden", "true");
    this.marks.before(this.stops, this.live);
    this.lines = new RailLayer(network);
    this.lines.tracksAndAreas = false;
    const modes = new Map(network.routes.map((r) => [r.line, r.mode]));
    this.lines.shows = (stop) => stop.lines.some((line) => !this.hidden.has(cityFilter(modes.get(line) ?? "bus", line)));
    // Those coming to an open stop show at any zoom. All else is as on today's map.
    fleet.focusBuses = true;
    void this.loadVehicles();
    new ResizeObserver(() => {
      // The list may have given the map this size itself, and then it is as it should be.
      if (root.clientWidth !== this.camera.width || root.clientHeight !== this.camera.height) this.fit();
    }).observe(root);
    this.fit();
    gestures(root, this.camera, (panned) => {
      this.free();
      this.moved(panned);
      this.queue();
    }, (p) => {
      const { fix, stop } = this.target(p);
      if (press && fix) return () => press.vehicle(fix.id);
      if (press && stop) return () => press.stop(stop);
    });
    if (press) root.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse" || e.buttons) return;
      const { left, top } = root.getBoundingClientRect(), on = (e.target as Element).closest("button, .h-controls, .h-scale");
      const { fix, stop } = on ? {} as Target : this.target({ x: e.clientX - left, y: e.clientY - top });
      root.style.cursor = fix || stop ? "pointer" : "";
      root.title = fix ? titleOf(fix) + (fix.destination ? ` to ${shortSign(fix.destination)}` : "") : stop ? `Open ${stop.name}` : "";
    });
  }

  /** What is pressed there. The room around a vehicle's badge doesn't take a press from the stop beside it, as on today's map. */
  private target(p: Point): Target {
    // A tap there is for the point that the rider is choosing.
    if (this.scene.choosing) return {};
    const near = this.vehicles?.hit(this.camera, p), stop = this.showsStops ? this.lines.hit(this.camera, p, near ? 8 : undefined) : undefined;
    return { stop, fix: stop && near ? this.vehicles!.hit(this.camera, p, 0) : near };
  }
  /** Not on a board, which nobody presses. With a stop open the whole city has only its lines, and a trip has only its own stops. */
  private get showsStops() {
    const { pin, journey } = this.scene;
    return !!this.press && !journey && (!pin || this.camera.scale >= VEHICLE_DETAIL);
  }
  /** What is switched off, but for an open vehicle's own service. */
  private shownWith(only: Scene["only"]): ReadonlySet<MapFilter> {
    const open = only && this.fleet.get(only.id);
    return open ? new Set([...this.hidden].filter((id) => id !== cityFilter(open.mode, open.fix.line))) : this.hidden;
  }
  /** An open vehicle's line in its own color with its stops, and no other, as on today's map. */
  light(line?: string, selection?: LineSelection) {
    const { lines } = this;
    if (line === undefined) return void (lines.highlight = undefined);
    const mode = this.network.routes.find((r) => r.line === line)?.mode ?? "bus", color = badgeOf(line, mode).bg;
    if (selection?.stops.length) lines.highlightLine(line, color, selection.direction, selection.stops);
    else lines.highlight = { line, color };
  }
  setBuses(data: BusNetwork) {
    this.lines.setBuses(data);
    this.queue();
  }

  private async loadVehicles() {
    for (let wait = 2000; !this.vehicles; wait = Math.min(60_000, wait * 2)) {
      try {
        this.vehicles = new CityVehicles(await loadSprites(), () => this.queue(), lookOf);
      } catch {
        await new Promise((done) => setTimeout(done, wait));
      }
    }
    this.queue();
  }

  /** Takes up the size that the page gives it now. `held` keeps what it shows where that is on the screen, a whole trip too. */
  fit(held = false) {
    const { clientWidth, clientHeight } = this.root;
    if (!clientWidth || !clientHeight) return;
    this.beside = getComputedStyle(this.root).getPropertyValue("--layout").trim() === "rail";
    this.wide = innerWidth >= 680;
    const { pin } = this.scene, seen = pin && this.inside(this.camera.screen(pin.at), 22);
    if (held) this.camera.hold(clientWidth, clientHeight, this.beside);
    else this.camera.resize(clientWidth, clientHeight, this.beside);
    const dpr = Math.min(devicePixelRatio, 3);
    for (const c of [...this.canvases, this.stops, this.live]) [c.width, c.height] = [Math.round(clientWidth * dpr), Math.round(clientHeight * dpr)];
    if (this.framed && !held) this.frame();
    // Where the rider has moved an open stop out of sight, it stays out.
    if (seen) this.reveal();
    // A canvas is empty once its size is set, so not a frame later.
    this.draw();
  }

  /** Zoomed in, an open stop that is out of sight comes to the middle. The whole city has every stop in sight. */
  reveal() {
    const { pin } = this.scene;
    if (pin && this.camera.zoom > 1 && !this.inside(this.camera.screen(pin.at), 22)) this.camera.centre(pin.at);
  }

  /** A vehicle is where the list and the page's edges leave it in sight. */
  sees(id: string) {
    const at = this.where(id);
    return !!at && this.inside(this.camera.screen(at), 22);
  }
  /** Brings a vehicle to the middle. */
  show(id: string) {
    const at = this.where(id);
    if (at) this.camera.centre(at);
    this.queue();
  }

  /** Brings the next vehicles to an open stop into sight with it, on a map that the rider hasn't moved. */
  frameStop() {
    const { pin, next } = this.scene;
    if (!pin || !next || this.touches) return;
    const points = [pin.at, ...next.flatMap((id) => this.fleet.at(id, this.now(), performance.now(), this.still()) ?? [])];
    if (points.every((p) => this.inside(this.camera.screen(p), 22))) return;
    this.camera.frame(points, this.clear);
    this.queue();
  }

  /** What to leave at each edge, for the search and the buttons. */
  private get clear() {
    return this.beside ? { top: 110, right: 120, bottom: 90, left: 110 } : { top: 92, right: 78, bottom: 74, left: 52 };
  }

  /** Brings the whole trip into sight, clear of the search and the buttons. */
  frame() {
    const { journey } = this.scene;
    if (!journey) return void (this.framed = false);
    this.framed = true;
    const points = [...journey.places, ...[...journey.walks, ...journey.rides.map((r) => r.path)].flat().map(([x, y]) => ({ x, y }))];
    this.camera.frame(points, this.clear);
    this.queue();
  }

  /** How often the rider moved the map. Nothing else moves it after that, but what they ask for. */
  touches = 0;
  /** Lets the map stay where the rider puts it. */
  free() {
    this.framed = false;
    this.touches++;
  }

  /** What the list and the page's edges leave. */
  private get floor() { return this.camera.height - (this.beside ? 0 : 30); }
  private inside({ x, y }: Point, by: number) {
    return x >= by && y >= by && x <= this.camera.width - by && y <= this.floor - by;
  }

  queue() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.draw();
    });
  }

  /** Where the followed vehicle was when the map last went there. */
  private centred: Point = { x: 0, y: 0 };
  /** The followed vehicle has gone far enough to see since. */
  private ahead() {
    const { only } = this.scene, p = only?.follow && this.where(only.id);
    return !!p && Math.hypot(p.x - this.centred.x, p.y - this.centred.y) * this.camera.scale >= 0.5;
  }
  /** Where a vehicle is drawn now, in the map's units. */
  private where(id: string) { return this.fleet.at(id, this.now(), performance.now(), this.still()); }
  /** Once a second. Following moves the map, and otherwise only the markers move. */
  tick() {
    if (this.scene.only?.follow) this.queue();
    else this.place();
  }

  private draw() {
    const { only } = this.scene, followed = only?.follow && this.where(only.id);
    if (followed) this.camera.centre(this.centred = followed);
    const { camera: cam, canvases: [artCanvas, net, lines] } = this, dpr = lines.width / (cam.width || 1);
    if (!cam.width) return;
    Object.assign(this.root.dataset, { scale: cam.scale, ox: cam.ox, oy: cam.oy });
    const sky = Math.max(0, cam.oy);
    this.root.style.setProperty("--north", `${sky}px`);
    this.root.style.setProperty("--fade", `${Math.min(sky * 1.6, 0.16 * SF_ART.height) * cam.scale}px`);
    const art = artCanvas.getContext("2d")!;
    art.setTransform(dpr, 0, 0, dpr, 0, 0);
    art.clearRect(0, 0, cam.width, cam.height);
    this.art.paint(art, cam, dpr, this.night);
    if (!this.night) {
      art.fillStyle = "rgba(251,247,232,0.13)";
      art.fillRect(0, 0, cam.width, cam.height);
    }
    art.save();
    clipCity(art, cam);
    this.stations.drawHalls(art, cam);
    art.restore();

    const [over, ctx] = [net, lines].map((canvas) => {
      const layer = canvas.getContext("2d")!;
      layer.setTransform(1, 0, 0, 1, 0, 0);
      layer.clearRect(0, 0, canvas.width, canvas.height);
      layer.setTransform(dpr * cam.scale, 0, 0, dpr * cam.scale, dpr * cam.ox, dpr * cam.oy);
      layer.lineCap = layer.lineJoin = "round";
      return layer;
    }) as [CanvasRenderingContext2D, CanvasRenderingContext2D];
    const { scene, fleet } = this;
    // A trip has only its own, among the marks, and a place is chosen on a map without any.
    fleet.focus = scene.journey || scene.choosing ? new Set() : scene.pin ? new Set(scene.vehicles) : undefined;
    // An open stop's own are those of the rows beside it, and an open vehicle shows too.
    fleet.hidden = scene.pin ? new Set() : this.shownWith(scene.only);
    // Today's map fills the window, and its own rule goes by that.
    fleet.streetRail = streetRailFrom(innerWidth, innerHeight);
    // As one, so that lines on the same track are no stronger than one alone.
    net.style.opacity = this.scene.routes.length || this.scene.journey ? "0.25" : "0.95";
    this.lines.streetRail = fleet.showsStreetRail(cam.scale);
    this.lines.busesHidden = this.hidden.has("bus");
    this.lines.busRoutes = !this.lines.busesHidden;
    over.save();
    over.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.lines.draw(over, cam, this.night);
    over.restore();
    if (!this.lines.lit) this.drawNetwork(over);
    for (const route of this.scene.routes) this.drawRoute(ctx, route);
    if (this.scene.journey) this.drawJourney(ctx, this.scene.journey);
    this.place();
    this.nextLayout = 0;
    this.drawVehicles();
  }

  private drawStops(now: number, ms: number) {
    const { camera: cam, covered, fleet, lines, stops, vehicles } = this, ctx = stops.getContext("2d")!, dpr = stops.width / (cam.width || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cam.width, cam.height);
    // The list's edge lies over the foot of the map.
    lines.controls = [...covered, { x: 0, y: this.floor, w: cam.width, h: cam.height }];
    lines.names = this.names;
    lines.signs = this.stations.drawExits(ctx, cam);
    if (this.showsStops) lines.drawStops(ctx, cam, this.night, vehicles?.reserved(cam, fleet, this.still(), now) ?? []);
    else lines.labels = [...lines.controls, ...lines.signs];
    stops.dataset.line = lines.lit ? lines.highlight!.line : "";
    stops.dataset.names = lines.labels.flatMap((l) => l.stop?.name ?? []).join("|");
    this.nextLayout = ms + 250;
  }

  /** On a canvas of their own, so that they glide without the art being drawn again. */
  private drawVehicles() {
    cancelAnimationFrame(this.gliding);
    const { camera: cam, fleet, live, vehicles } = this, ctx = live.getContext("2d")!, dpr = live.width / (cam.width || 1), ms = performance.now(), now = this.now();
    if (cam.width && ms >= this.nextLayout) this.drawStops(now, ms);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, live.width, live.height);
    if (!vehicles || !cam.width) return;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (cam.scale >= FULL_SPRITES) clipCity(ctx, cam);
    const { moving, pulsing } = vehicles.draw(ctx, cam, fleet, this.lines.labels, now, ms, this.still(), this.scene.only?.id);
    ctx.restore();
    Object.assign(live.dataset, { vehicles: vehicles.shown, scale: cam.scale, shown: fleet.shown });
    if (!moving && !pulsing) return;
    const next = (time: number) => {
      // The map goes along with the one that it follows.
      if (moving && this.ahead()) this.queue();
      else if (moving || time - ms >= 30) this.drawVehicles();
      else this.gliding = requestAnimationFrame(next);
    };
    this.gliding = requestAnimationFrame(next);
  }

  private stroke(ctx: CanvasRenderingContext2D, paths: readonly Path[], color: string, width: number, dash: number[] = []) {
    const k = this.camera.scale;
    ctx.strokeStyle = color;
    ctx.lineWidth = width / k;
    ctx.setLineDash(dash.map((n) => n / k));
    ctx.beginPath();
    for (const path of paths) path.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.stroke();
  }

  private drawNetwork(ctx: CanvasRenderingContext2D) {
    // An open streetcar or cable car has its tracks at any zoom, as it shows at any itself.
    const { wide } = this, { only } = this.scene, open = only && this.fleet.get(only.id)?.mode, hidden = this.shownWith(only);
    const tracks = this.network.routes.flatMap(({ line, mode, paths }) => {
      // BART's four lines share their track here, and both ways of a train line.
      if (hidden.has(cityFilter(mode, line)) || (mode === "bart" && line !== "Yellow") || (isStreetRail(mode) && mode !== open && !this.fleet.showsStreetRail(this.camera.scale))) return [];
      const own = mode === "bart" || mode === "train" ? paths.slice(0, 1) : paths;
      // Side by side on Market Street, as their vehicles are.
      return [{ mode, path: mode === "bart" || mode === "f" ? marketLanes(own, mode, this.camera.scale) as Path[] : own }];
    });
    for (const { mode, path } of tracks) this.stroke(ctx, path, this.night ? NIGHT : "#fffefa", mode === "cable" ? (wide ? 4.4 : 3.6) : mode === "metro" ? (wide ? 6.5 : 5.1) : wide ? 7.6 : 5.8);
    for (const { mode, path } of tracks) {
      this.stroke(ctx, path, TRACK[mode], mode === "cable" ? (wide ? 2.2 : 1.8) : mode === "metro" ? (wide ? 3.6 : 2.8) : wide ? 4.6 : 3.6);
      if (mode !== "metro" && mode !== "cable") this.stroke(ctx, path, "#fff", 1.1, mode === "f" ? [] : [4, 3]);
    }
  }

  private drawJourney(ctx: CanvasRenderingContext2D, { walks, rides, places }: Journey) {
    const k = this.camera.scale;
    this.stroke(ctx, walks, "#fffefa", 6);
    this.stroke(ctx, walks, INK, 3.2, [0.1, 6.5]);
    const ring = ({ x, y }: Point, radius: number, width: number) => {
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(x, y, radius / k, 0, 7);
      ctx.fillStyle = "#fff";
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = width / k;
      ctx.stroke();
    };
    for (const { line, mode, path, stops } of rides) {
      const { bg, fg } = badgeOf(line, mode), pale = !/^#f/i.test(fg);
      this.stroke(ctx, [path], "#fff", pale ? 11 : 9.5);
      // A pale line needs an edge to be seen on the art.
      if (pale) this.stroke(ctx, [path], INK, 8);
      this.stroke(ctx, [path], bg, pale ? 4.6 : 6);
      for (const stop of spaced(stops, 15 / k)) ring(stop, 3.8, 2.2);
    }
    for (const place of places) if (!place.way) ring(place, 7.5, 2.8);
  }

  private drawRoute(ctx: CanvasRenderingContext2D, route: Route) {
    const { wide } = this, k = this.camera.scale, color = badgeOf(route.line, route.mode).bg;
    this.stroke(ctx, route.paths, "#fff", wide ? 10.8 : 8.8);
    this.stroke(ctx, route.paths, color, wide ? 6.4 : 5.2);
    for (const { x, y } of spaced(route.stops, (this.scene.oneWay ? 24 : 15) / k)) {
      ctx.beginPath();
      ctx.arc(x, y, (wide ? 3.6 : 2.8) / k, 0, 7);
      ctx.fillStyle = "#fff";
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = (wide ? 2.1 : 1.7) / k;
      ctx.stroke();
    }
    if (!this.scene.oneWay) return;
    for (const path of route.paths) for (const { x, y, angle } of arrowsAlong(path, 62 / k, 5 / k)) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.scale(1 / k, 1 / k);
      ctx.beginPath();
      ctx.moveTo(-5, -4);
      ctx.lineTo(2, 0);
      ctx.lineTo(-5, 4);
      ctx.strokeStyle = color;
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.restore();
    }
  }

  /** Puts the markers and names where there is room for them, the most useful first. */
  place() {
    const { camera: cam, scene, wide } = this, { left, top } = this.root.getBoundingClientRect();
    const taken: Box[] = [...document.querySelectorAll(".h-controls, .h-scale, .h-nav button, [data-covers]")].map((n) => n.getBoundingClientRect())
      .filter((r) => r.width).map((r) => [r.left - left, r.top - top, r.right - left, r.bottom - top]);
    const buttons: string[] = [], texts: string[] = [];
    const room = (x: number, y: number, rx: number, ry: number) =>
      x - rx >= 1 && x + rx <= cam.width - 1 && y - ry >= 1 && y + ry <= this.floor - 1 &&
      !taken.some(([l, t, r, b]) => x + rx + 2 > l && x - rx - 2 < r && y + ry + 2 > t && y - ry - 2 < b);
    const place = ({ x, y }: Point) => `style="transform:translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-50%)"`;
    const button = (p: Point, id: string, label: string, mark: string, always = false) => {
      if (always ? !this.inside(p, 0) : !room(p.x, p.y, 22, 22)) return false;
      taken.push([p.x - 22, p.y - 22, p.x + 22, p.y + 22]);
      buttons.push(`<button type="button" id="h-${esc(id)}" ${place(p)} aria-label="${esc(label)}">${mark}</button>`);
      return true;
    };
    const text = (p: Point, words: string, kind: string, rx: number, ry: number) => {
      if (!room(p.x, p.y, rx, ry)) return false;
      taken.push([p.x - rx, p.y - ry, p.x + rx, p.y + ry]);
      texts.push(`<span id="h-${kind.slice(2, 5)}-${esc(words)}" class="${kind}" aria-hidden="true" ${place(p)}>${esc(words)}</span>`);
      return true;
    };

    const { pin, me } = scene;
    const { journey } = scene;
    if (journey) {
      const end = (p: Journey["places"][number], dys: number[]) => {
        const { x, y } = cam.screen(p), rx = p.name.length * 3.8 + 11, near = Math.min(Math.max(x, rx + 8), Math.max(rx + 8, cam.width - rx - 8));
        // To one side where the middle has no room, as beside the buttons.
        [near, x - rx + 12, x + rx - 12].some((at) => dys.some((dy) => text({ x: at, y: y + dy }, p.name, "h-end", rx, 15)));
      };
      for (const p of journey.places) if (!p.way) {
        const { x, y } = cam.screen(p);
        taken.push([x - 9, y - 9, x + 9, y + 9]);
      }
      // The trip's own vehicle, or else its line's badge.
      const ms = performance.now(), seen = journey.vehicle && this.fixes().find((f) => f.id === journey.vehicle!.id), at = seen && this.fleet.at(seen.id, this.now(), ms, this.still());
      if (seen && at && this.now() - seen.time < 600) button(cam.screen(at), `v-${seen.id}`, journey.vehicle!.label, marker(seen, this.fleet.get(seen.id)?.mode ?? "bus"));
      for (const r of journey.rides) {
        if (seen && at && seen.line === r.line) continue;
        const p = cam.screen(middleOf(r.path));
        if (!this.inside(p, 12)) continue;
        taken.push([p.x - 16, p.y - 14, p.x + 16, p.y + 14]);
        texts.push(`<span id="h-line-${esc(r.line)}" aria-hidden="true" ${place(p)}>${marker({ line: r.line }, r.mode)}</span>`);
      }
      if (this.names) {
        for (const p of journey.places) if (!p.way) end(p, [-27, 27, -46, 46]);
        for (const p of journey.places) if (p.way) {
          const { x, y } = cam.screen(p), rx = p.name.length * 3.1 + 4;
          [[rx + 9, 8], [-rx - 9, -8], [0, 19], [0, -19]].some(([dx, dy]) => text({ x: x + dx!, y: y + dy! }, p.name, "h-name", rx, 8));
        }
      }
    }
    if (pin) button(cam.screen(pin.at), "pin", pin.label, `<i class="h-pin">${icon(pin.way, 22, 2.5)}</i>`, true);
    else if (me && journey) texts.push(`<span id="h-here" role="img" aria-label="${esc(me.label)}" ${place(cam.screen(me.at))}><i class="h-me"></i></span>`);
    else if (me) button(cam.screen(me.at), "pin", me.label, '<i class="h-me"></i>', true);

    const followed = scene.only?.id ? this.where(scene.only.id) : undefined;
    // For the names alone, as it is what the vehicles' own layout goes around.
    const own = followed && cam.screen(followed), kept: Box | undefined = own && [own.x - 30, own.y - 30, own.x + 30, own.y + 30];
    if (kept) taken.push(kept);
    if (scene.choosing) {
      const p = cam.middle;
      taken.push([p.x - 60, p.y - 16, p.x + 60, p.y + 16]);
      texts.push(`<span id="h-start" class="h-end" aria-hidden="true" ${place(p)}>+ Start here</span>`);
    } else if (pin) {
      const longest = (s: string) => s.length * (wide ? 4 : 3.6) + 10;
      if (this.names) for (const end of scene.routes.flatMap((r) => r.ends)) {
        const { x, y } = cam.screen(end), rx = longest(end.name), west = end.x < SF_ART.width / 2;
        if (!this.inside({ x, y }, 0)) continue;
        const cx = clamp(x + (west ? 0 : wide ? 7 : -29), rx + 8, Math.max(rx + 8, cam.width - rx - 8));
        const over = wide ? [-36, -64] : [-64, -53, -28], under = [wide ? 30 : 24];
        for (const dy of west ? [...under, -28, ...over] : [...over, ...under]) if (text({ x: cx, y: y + dy }, end.name, "h-end", rx, 16)) break;
      }
    }
    if (this.names && !journey && !this.lines.lit) for (const [x, y, name, kind] of wide ? pin ? WIDE_NAMES.map((n): Name => n[2] === "Sunset" ? [310, 699, n[2]] : n) : WIDE_NAMES : pin ? STOP_NAMES : HOME_NAMES) {
      text(cam.screen({ x, y }), name, `h-name ${wide && kind || ""}`, name.length * (wide ? 3.96 : 3.1), 10);
    }
    put(this.marks, texts.join("") + buttons.join(""));
    this.covered = taken.filter((box) => box !== kept).map(([l, t, r, b]) => ({ x: l, y: t, w: r - l, h: b - t }));
  }
}

/** The approved colours. They are the agencies' own, a little darker or warmer where those are hard to read on the art. */
export function badgeOf(line: string, mode: string) {
  const own = lineBadge(line, mode as Parameters<typeof lineBadge>[1], () => undefined);
  return { ...own, bg: COLORS[line] ?? own.bg };
}

/** A service's line as the network has it, for the map menu. */
export function trackSample(mode: keyof typeof TRACK) {
  const line = (color: string, width: number, dash = "") => `<path d="M3 8H33" stroke="${color}" stroke-width="${width}"${dash && ` stroke-dasharray="${dash}"`}/>`;
  return `<svg class="h-sample" aria-hidden="true" width="36" height="16" fill="none">${line(TRACK[mode], mode === "cable" ? 2.2 : mode === "metro" ? 3.6 : 4.6)}${mode === "metro" || mode === "cable" ? "" : line("#fff", 1.1, mode === "f" ? "" : "4 3")}</svg>`;
}

/** The same, for the vehicles that today's map draws. */
const lookOf: LineLookup = ({ agency, line }) => {
  const color = COLORS[line];
  return color ? { color, textColor: lineBadge(line, agency === "bart" ? "bart" : line === "F" ? "f" : "metro", () => undefined).fg } : undefined;
};

function marker(fix: Pick<Fix, "line">, mode: string) {
  const { text, bg, fg } = badgeOf(fix.line, mode);
  return `<span class="h-vehicle" data-shape="${badgeShape(text)}" style="background:${esc(bg)};color:${esc(fg)}"><b>${esc(text)}</b></span>`;
}
/** "N Muni Metro", "BART Yellow Line", "7". */
export function titleOf({ id, line }: Pick<Fix, "id" | "line">) {
  if (line === "Caltrain") return line;
  if (id.startsWith("bart:")) return `BART ${line} Line`;
  const shape = badgeShape(line);
  return shape === "circle" ? `${line} Muni Metro` : shape === "diamond" ? `${line} streetcar` : line;
}

/** A line in a list. */
export function badge({ line, mode }: { line: string; mode: string }) {
  const { text, bg, fg } = badgeOf(line, mode);
  return `<span class="h-badge" data-shape="${badgeShape(text)}" style="background:${esc(bg)};color:${esc(fg)}"><b>${esc(text)}</b></span>`;
}
