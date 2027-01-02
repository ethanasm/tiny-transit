// The home's map: the whole network over the art, or the open stop's lines over a quiet one, with a few markers.
import type { Point } from "@tms/shared/city-planner";
import { type Fix, type Network, SF_ART, clamp } from "../map/sf";
import { CityArt } from "../map/sf-draw";
import { type CityFleet, lineBadge } from "../map/sf-fleet";
import { shortSign } from "../ui/departures";
import { badgeShape } from "../ui/format";
import { HomeCamera } from "./camera";
import { COLORS } from "./colors";
import { esc, icon, put } from "./html";
import { type Journey, type Path, type Route, arrowsAlong, beside, middleOf, pickVehicles, spaced } from "./routes";
import type { Way } from "./times";

/** What the map shows now. */
export interface Scene {
  routes: Route[];
  /** The open stop. Its marker opens both ways from it. */
  pin?: { at: Point; way: Way | "both"; label: string };
  /** The routes have arrows on them, as only one way is open. */
  oneWay: boolean;
  /** For each of the open stop's rows, the vehicles that its times are for, soonest first. One of each shows. */
  vehicles: { ids: string[]; label: string }[];
  /** The trip under way, in place of an open stop's lines. */
  journey?: Journey;
  /** Where the rider is, and the stop that their dot opens. */
  me?: { at: Point; label: string };
  /** The one vehicle that shows, by its id. With `follow` the map stays on it. */
  only?: { id: string; follow: boolean };
  /** The middle of the map is being chosen as a place to start from. */
  choosing?: boolean;
}
export const NOTHING: Scene = { routes: [], oneWay: false, vehicles: [] };

/** Edges and rings. */
const INK = "#193659";
const TRACK = { metro: "#067865", f: "#bd7305", bart: "#263e69", train: "#c64242" } as const;
/** How much further in than the whole city there is room for more than one vehicle of each line. */
const CLOSER = 1.6;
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
  rail = true;
  names = true;
  private readonly art = new CityArt(() => this.queue());
  private readonly canvases: [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement];
  private readonly marks: HTMLElement;
  private held = new Set<string>();
  private queued = false;
  private beside = false;
  private wide = false;
  /** The whole trip shows, and goes on doing so as the page changes shape, until the rider moves the map. */
  private framed = false;

  /** Nothing glides: the device asks for that, or the rider here. */
  still = () => false;

  /** `fleet` says where vehicles are; `now` is the server's time. */
  constructor(private readonly root: HTMLElement, private readonly network: Network, private readonly fleet: CityFleet,
    private fixes: () => readonly Fix[], private now: () => number, private dragged: () => void) {
    this.canvases = [root.querySelector(".h-art")!, root.querySelector(".h-net")!, root.querySelector(".h-lines")!];
    this.marks = root.querySelector(".h-marks")!;
    new ResizeObserver(() => this.fit()).observe(root);
    this.fit();
    this.listen();
  }

  private fit() {
    const { clientWidth, clientHeight } = this.root;
    if (!clientWidth || !clientHeight) return;
    this.beside = getComputedStyle(this.root).getPropertyValue("--layout").trim() === "rail";
    this.wide = innerWidth >= 680;
    this.camera.resize(clientWidth, clientHeight, this.beside);
    const dpr = Math.min(devicePixelRatio, 3);
    for (const c of this.canvases) [c.width, c.height] = [Math.round(clientWidth * dpr), Math.round(clientHeight * dpr)];
    if (this.framed) this.frame();
    this.reveal();
    // A canvas is empty once its size is set, so not a frame later.
    this.draw();
  }

  /** Zoomed in, an open stop that is out of sight comes to the middle. The whole city has every stop in sight. */
  reveal() {
    const { pin } = this.scene;
    if (pin && this.camera.zoom > 1 && !this.inside(this.camera.screen(pin.at), 22)) this.camera.centre(pin.at);
  }

  /** Brings the whole trip into sight, clear of the search and the buttons. */
  frame() {
    const { journey } = this.scene;
    if (!journey) return void (this.framed = false);
    this.framed = true;
    const points = [...journey.places, ...[...journey.walks, ...journey.rides.map((r) => r.path)].flat().map(([x, y]) => ({ x, y }))];
    this.camera.frame(points, this.beside ? { top: 110, right: 120, bottom: 90, left: 110 } : { top: 92, right: 78, bottom: 74, left: 52 });
    this.queue();
  }

  /** Lets the map stay where the rider puts it. */
  free() { this.framed = false; }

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

  /** Where a vehicle is drawn now, in the map's units. */
  private where(id: string) { return this.fleet.at(id, this.now(), performance.now(), this.still()); }
  /** Once a second. Following moves the map, and otherwise only the markers move. */
  tick() {
    if (this.scene.only?.follow) this.queue();
    else this.place();
  }

  private draw() {
    const { only } = this.scene, followed = only?.follow && this.where(only.id);
    if (followed) this.camera.centre(followed);
    const { camera: cam, canvases: [artCanvas, net, lines] } = this, dpr = lines.width / (cam.width || 1);
    if (!cam.width) return;
    const sky = Math.max(0, cam.oy);
    this.root.style.setProperty("--north", `${sky}px`);
    this.root.style.setProperty("--fade", `${Math.min(sky * 1.6, 0.16 * SF_ART.height) * cam.scale}px`);
    const art = artCanvas.getContext("2d")!;
    art.setTransform(dpr, 0, 0, dpr, 0, 0);
    art.clearRect(0, 0, cam.width, cam.height);
    this.art.paint(art, cam, dpr, false);
    art.fillStyle = "rgba(251,247,232,0.13)";
    art.fillRect(0, 0, cam.width, cam.height);

    const [over, ctx] = [net, lines].map((canvas) => {
      const layer = canvas.getContext("2d")!;
      layer.setTransform(1, 0, 0, 1, 0, 0);
      layer.clearRect(0, 0, canvas.width, canvas.height);
      layer.setTransform(dpr * cam.scale, 0, 0, dpr * cam.scale, dpr * cam.ox, dpr * cam.oy);
      layer.lineCap = layer.lineJoin = "round";
      return layer;
    }) as [CanvasRenderingContext2D, CanvasRenderingContext2D];
    // As one, so that lines on the same track are no stronger than one alone.
    net.style.opacity = this.scene.routes.length || this.scene.journey ? "0.25" : "0.95";
    if (this.rail) this.drawNetwork(over);
    for (const route of this.scene.routes) this.drawRoute(ctx, route);
    if (this.scene.journey) this.drawJourney(ctx, this.scene.journey);
    this.place();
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
    const { wide } = this;
    const tracks = this.network.routes.flatMap(({ line, mode, paths }) => {
      // BART's four lines share their track here.
      if (mode === "cable" || (mode === "bart" && line !== "Yellow") || !paths[0]) return [];
      const side = (mode === "f" ? -1 : mode === "bart" ? 1 : 0) * (wide ? 6 : 5) / this.camera.scale;
      return [{ mode, path: [beside(paths[0], side)] }];
    });
    for (const { mode, path } of tracks) this.stroke(ctx, path, "#fffefa", mode === "metro" ? (wide ? 6.5 : 5.1) : wide ? 7.6 : 5.8);
    for (const { mode, path } of tracks) {
      this.stroke(ctx, path, TRACK[mode], mode === "metro" ? (wide ? 3.6 : 2.8) : wide ? 4.6 : 3.6);
      if (mode !== "metro") this.stroke(ctx, path, "#fff", 1.1, mode === "f" ? [] : [4, 3]);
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

    const ms = performance.now(), now = this.now();
    const positions = this.fixes().flatMap((fix) => {
      const p = this.fleet.at(fix.id, now, ms, this.still()), mode = this.fleet.get(fix.id)?.mode;
      return p && mode && (mode !== "cable" || fix.id === scene.only?.id) ? [{ id: fix.id, line: fix.line, mode, fix, at: cam.screen(p) }] : [];
    });
    const mark = (v: typeof positions[number], label: string, p = v.at) => button(p, `v-${v.id}`, label, marker(v.fix, v.mode));
    if (journey) {
      // Its own marks are all there is room for.
    } else if (scene.only) {
      const v = positions.find((p) => p.id === scene.only!.id);
      if (v && this.inside(v.at, 0)) {
        taken.push([v.at.x - 30, v.at.y - 30, v.at.x + 30, v.at.y + 30]);
        texts.push(`<span id="h-watched" aria-hidden="true" ${place(v.at)}>${marker(v.fix, v.mode)}</span>`);
      }
    } else if (scene.choosing) {
      const p = cam.middle;
      taken.push([p.x - 60, p.y - 16, p.x + 60, p.y + 16]);
      texts.push(`<span id="h-start" class="h-end" aria-hidden="true" ${place(p)}>+ Start here</span>`);
    } else if (pin) {
      // Over the line, whose stops stay in sight, or under it. The soonest may be too close to the stop's own marker.
      for (const { ids, label } of scene.vehicles) ids.some((id) => {
        const v = positions.find((q) => q.id === id);
        return v && [wide ? -19 : -16, 24].some((dy) => mark(v, label, { x: v.at.x, y: v.at.y + dy }));
      });
      const longest = (s: string) => s.length * (wide ? 4 : 3.6) + 10;
      if (this.names) for (const end of scene.routes.flatMap((r) => r.ends)) {
        const { x, y } = cam.screen(end), rx = longest(end.name), west = end.x < SF_ART.width / 2;
        if (!this.inside({ x, y }, 0)) continue;
        const cx = clamp(x + (west ? 0 : wide ? 7 : -29), rx + 8, Math.max(rx + 8, cam.width - rx - 8));
        const over = wide ? [-36, -64] : [-64, -53, -28], under = [wide ? 30 : 24];
        for (const dy of west ? [...under, -28, ...over] : [...over, ...under]) if (text({ x: cx, y: y + dy }, end.name, "h-end", rx, 16)) break;
      }
    } else if (this.rail) {
      const trains = positions.filter((v) => v.mode !== "bus" && this.now() - v.fix.time < 600);
      const shown = pickVehicles(trains, this.held, taken.map(([l, t, r, b]) => ({ x: (l + r) / 2, y: (t + b) / 2 })), (p) => room(p.x, p.y, 22, 22));
      this.held = new Set(shown.map((v) => v.id));
      for (const v of cam.zoom < CLOSER ? shown : [...shown, ...trains.filter((t) => !this.held.has(t.id))]) mark(v, v.fix.destination ? `${titleOf(v.fix)} to ${shortSign(v.fix.destination)}` : titleOf(v.fix));
    }
    if (this.names && !journey) for (const [x, y, name, kind] of wide ? pin ? WIDE_NAMES.map((n): Name => n[2] === "Sunset" ? [310, 699, n[2]] : n) : WIDE_NAMES : pin ? STOP_NAMES : HOME_NAMES) {
      text(cam.screen({ x, y }), name, `h-name ${wide && kind || ""}`, name.length * (wide ? 3.96 : 3.1), 10);
    }
    put(this.marks, texts.join("") + buttons.join(""));
  }

  /** Dragging, pinching and the wheel. A press that moved the map presses nothing on it. */
  private listen() {
    const { root, camera } = this, fingers = new Map<number, Point>();
    const local = (e: MouseEvent) => {
      const { left, top } = root.getBoundingClientRect();
      return { x: e.clientX - left, y: e.clientY - top };
    };
    let dragged = false;
    const change = () => {
      this.framed = false;
      this.queue();
    };
    root.addEventListener("wheel", (e) => {
      e.preventDefault();
      camera.zoomBy(Math.exp(-0.002 * e.deltaY * (e.deltaMode ? 16 : 1)), local(e));
      change();
    }, { passive: false });
    root.addEventListener("pointerdown", (e) => {
      if (!fingers.size) dragged = false;
      if (e.button || (e.target as Element).closest(".h-controls, .h-scale")) return;
      fingers.set(e.pointerId, local(e));
    });
    root.addEventListener("pointermove", (e) => {
      const before = fingers.get(e.pointerId), p = local(e);
      // Let go where the page couldn't see it.
      if (!e.buttons) return void fingers.delete(e.pointerId);
      if (!before || (!dragged && Math.hypot(p.x - before.x, p.y - before.y) < 4)) return;
      if (!dragged) root.setPointerCapture(e.pointerId);
      dragged = true;
      fingers.set(e.pointerId, p);
      const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        const far = (q: Point) => Math.max(1, Math.hypot(q.x - other.x, q.y - other.y));
        camera.zoomBy(far(p) / far(before), { x: (other.x + before.x) / 2, y: (other.y + before.y) / 2 });
        camera.pan((p.x - before.x) / 2, (p.y - before.y) / 2);
      } else {
        camera.pan(p.x - before.x, p.y - before.y);
        this.dragged();
      }
      change();
    });
    const lift = (e: PointerEvent) => fingers.delete(e.pointerId);
    addEventListener("pointerup", lift);
    addEventListener("pointercancel", lift);
    root.addEventListener("click", (e) => {
      if (!e.detail || !dragged) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);
  }
}

/** The approved colours. They are the agencies' own, a little darker or warmer where those are hard to read on the art. */
export function badgeOf(line: string, mode: string) {
  const own = lineBadge(line, mode as Parameters<typeof lineBadge>[1], () => undefined);
  return { ...own, bg: COLORS[line] ?? own.bg };
}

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
