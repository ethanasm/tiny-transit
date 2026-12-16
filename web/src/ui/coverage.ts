import "./coverage.css";
import { serverNow } from "../data/clock";
import { CityArt, RailLayer } from "../map/sf-draw";
import { type Fix, type Network, type Stop, SfCamera, modes } from "../map/sf";
import { type Pt, wheelAction } from "../map/view";
import type { Sprites } from "../vehicles/sprites";
import { keysBelongElsewhere } from "./scrubber";
import { ZOOM_STEP } from "./zoom";

export function coverageControl(app: HTMLElement, sprites: Sprites, fixture: boolean) {
  const group = document.createElement("div");
  group.className = "coverage";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Map coverage");
  group.innerHTML = '<button type="button" aria-pressed="true">Market Street</button><button type="button" aria-pressed="false">All SF</button>';
  app.append(group);

  // Preserve the measured planner layout and its camera, including an open
  // vehicle card, while the independent north-up map occupies the window.
  const market = [...app.children].filter((el): el is HTMLElement =>
    el instanceof HTMLElement && !el.matches(".coverage, .lighting, .attrib"));
  let city: ReturnType<typeof cityMap> | undefined;
  function show(all: boolean) {
    if (all === app.hasAttribute("data-sf")) return;
    app.toggleAttribute("data-sf", all);
    app.dispatchEvent(new Event("coveragechange"));
    for (const el of market) el.inert = all;
    group.firstElementChild!.setAttribute("aria-pressed", String(!all));
    group.lastElementChild!.setAttribute("aria-pressed", String(all));
    if (all) city ??= cityMap(app, sprites, fixture);
    city?.show(all);
  }
  group.firstElementChild!.addEventListener("click", () => show(false));
  group.lastElementChild!.addEventListener("click", () => show(true));
  return () => city?.redraw();
}

function cityMap(app: HTMLElement, sprites: Sprites, fixture: boolean) {
  const root = document.createElement("section");
  root.className = "sf";
  root.setAttribute("aria-label", "San Francisco rail map");
  root.innerHTML = `
    <header class="sf-head"><strong><img alt="" src="/favicon.svg">Tiny Transit</strong><span>San Francisco</span></header>
    <canvas class="sf-map" tabindex="0" aria-label="Rail routes and stops across San Francisco" aria-describedby="sf-keys"></canvas>
    <span id="sf-keys">Use arrow keys to pan and plus or minus to zoom. Choose a stop to see its lines.</span>
    <div role="group" aria-label="City map controls" class="sf-tools">
      <button aria-label="Zoom in" title="Zoom in">+</button>
      <button aria-label="Zoom out" title="Zoom out">−</button>
      <button aria-label="Fit all of San Francisco" title="Fit all of San Francisco"><svg viewBox="0 0 24 24"><path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/><circle cx="12" cy="12" r="3"/></svg></button>
      <label title="Find a stop"><svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5" /></svg>
        <select aria-label="Find a stop"><option value="">Find a stop</option></select>
      </label>
    </div>
    <div role="status" class="sf-status">Loading rail map…</div>
    <div class="sf-stop" hidden>
      <div aria-live="polite"><strong></strong><div class="sf-lines"></div></div>
      <button aria-label="Close stop details">×</button>
    </div>
    <footer class="sf-footer"><div class="sf-legend" aria-label="Rail services"></div>
      <span class="sf-north">↑ &nbsp; North up</span>
    </footer>`;
  app.append(root);
  const legend = root.querySelector(".sf-legend")!;
  for (const [id, [name, day, night]] of Object.entries(modes)) {
    const item = document.createElement("span");
    item.style.setProperty("--day", day);
    item.style.setProperty("--night", night);
    item.innerHTML = `<i class="${id}"></i><span>${name}</span>`;
    legend.append(item);
  }
  const canvas = root.querySelector("canvas")!;
  const ctx = canvas.getContext("2d")!;
  const select = root.querySelector("select")!;
  const status = root.querySelector<HTMLElement>(".sf-status")!;
  const details = root.querySelector<HTMLElement>(".sf-stop")!;
  const buttons = root.querySelectorAll(".sf-tools button");
  const cam = new SfCamera();
  const art = new CityArt(redraw);
  let rail: RailLayer | undefined;
  let selected: Stop | undefined;
  let fixes: Fix[] = [];
  let queued = false;
  let dpr = 1;

  function redraw() {
    if (queued || root.hidden) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (root.hidden || !cam.width) return;
      const night = document.body.hasAttribute("data-night");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cam.width, cam.height);
      art.draw(ctx, cam, dpr, night);
      rail?.draw(ctx, cam, night, fixes, serverNow(), selected);
      buttons[0]!.setAttribute("aria-disabled", String(cam.scale >= cam.max));
      buttons[1]!.setAttribute("aria-disabled", String(cam.scale <= cam.min));
    });
  }
  function resize() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    dpr = Math.min(3, window.devicePixelRatio);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    cam.resize(width, height);
    redraw();
  }
  new ResizeObserver(resize).observe(canvas);

  function choose(stop?: Stop) {
    selected = stop;
    details.hidden = !stop;
    if (stop) {
      details.querySelector("strong")!.textContent = stop.name;
      const lines = details.querySelector(".sf-lines")!;
      lines.replaceChildren();
      // Include both directions when the two platforms have different services.
      const services = new Set(rail?.data.stops.filter((s) => s.name === stop.name).flatMap((s) => s.lines));
      for (const line of services) {
        const badge = document.createElement("span");
        const mode = rail?.byLine.get(line);
        badge.style.background = mode === "f" ? "#9d5111" : modes[mode ?? "metro"][1];
        badge.textContent = mode === "bart" ? `BART ${line}` : line;
        lines.append(badge);
      }
      cam.move(stop, cam.middle, Math.max(cam.scale, 2));
    }
    redraw();
  }

  select.onchange = () => {
    if (select.value) choose(rail?.data.stops[Number(select.value)]);
    select.value = "";
  };
  details.querySelector("button")!.onclick = () => { choose(); canvas.focus(); };
  buttons[0]!.addEventListener("click", () => { cam.zoom(ZOOM_STEP); redraw(); });
  buttons[1]!.addEventListener("click", () => { cam.zoom(1 / ZOOM_STEP); redraw(); });
  buttons[2]!.addEventListener("click", () => { choose(); cam.fit(); });
  gestures(canvas, cam, redraw, (p) => choose(rail?.hit(cam, p)));

  document.addEventListener("keydown", (e) => {
    if (root.hidden || keysBelongElsewhere(e)) return;
    switch (e.key) {
      case "+": case "=": cam.zoom(ZOOM_STEP); break;
      case "-": case "_": cam.zoom(1 / ZOOM_STEP); break;
      case "ArrowLeft": cam.pan(80, 0); break;
      case "ArrowRight": cam.pan(-80, 0); break;
      case "ArrowUp": cam.pan(0, 80); break;
      case "ArrowDown": cam.pan(0, -80); break;
      case "Escape": if (!selected) return; choose(); canvas.focus(); break;
      default: return;
    }
    e.preventDefault();
    redraw();
  });

  let unavailable = false;
  function report() {
    if (rail) {
      status.textContent = unavailable ? "Live positions unavailable" : "";
      status.hidden = !unavailable;
    }
  }

  async function load() {
    status.textContent = "Loading rail map…";
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}sf/rail.json`, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error("Rail map unavailable");
      const data: Network = await res.json();
      rail = new RailLayer(data, sprites, redraw);
      // Two directions can share a stop name. Present one choice for
      // the pair instead of two indistinguishable entries.
      const seen = new Set<string>();
      const stops = data.stops.flatMap(({ name }, i) => {
        if (seen.has(name)) return [];
        seen.add(name);
        return [new Option(name, String(i))];
      });
      stops.sort((a, b) => a.text.localeCompare(b.text));
      select.append(...stops);
      report();
      redraw();
    } catch {
      status.textContent = "Couldn’t load rail routes. ";
      const retry = document.createElement("button");
      retry.textContent = "Try again";
      retry.onclick = load;
      status.append(retry);
    }
  }
  void load();

  // All SF is an additional feed. No background polling in the corridor
  // or while the app is hidden, and no live requests during fixture replay.
  let request: AbortController | undefined;
  let timer: number | undefined;
  async function poll() {
    if (fixture || root.hidden || document.hidden) return;
    const current = new AbortController();
    request = current;
    try {
      const res = await fetch("/api/sf-vehicles", {
        cache: "no-store", signal: AbortSignal.any([current.signal, AbortSignal.timeout(10000)]),
      });
      if (!res.ok) throw new Error("Live feed unavailable");
      const data: { vehicles: Fix[] } = await res.json();
      if (current.signal.aborted) return;
      fixes = data.vehicles.filter((f) => [f.x, f.y, f.time, f.angle].every(Number.isFinite));
      unavailable = false;
    } catch {
      if (current.signal.aborted) return;
      unavailable = true;
    }
    report();
    redraw();
    timer = window.setTimeout(poll, 15000);
  }
  function sync() {
    request?.abort();
    clearTimeout(timer);
    void poll();
  }
  document.addEventListener("visibilitychange", sync);
  return {
    show(active: boolean) {
      root.hidden = !active;
      if (active) resize();
      sync();
    },
    redraw,
  };
}

function gestures(canvas: HTMLCanvasElement, cam: SfCamera, redraw: () => void, tap: (p: Pt) => void) {
  const pointers = new Map<number, Pt>();
  const pos = (e: PointerEvent) => ({ x: e.offsetX, y: e.offsetY });
  const distance = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
  const mid = (a: Pt, b: Pt) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  let down: Pt | undefined;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || pointers.size >= 2) return;
    canvas.setPointerCapture(e.pointerId);
    const p = pos(e);
    pointers.set(e.pointerId, p);
    down = pointers.size === 1 ? p : undefined;
  });
  canvas.addEventListener("pointermove", (e) => {
    const from = pointers.get(e.pointerId);
    if (!from) return;
    const to = pos(e);
    if (down && distance(down, to) > 6) down = undefined;
    pointers.delete(e.pointerId);
    const other = pointers.values().next().value;
    if (other) {
      const span = distance(other, from);
      if (span > 0) cam.move(cam.world(mid(from, other)), mid(to, other), cam.scale * distance(other, to) / span);
    } else if (!down) cam.pan(to.x - from.x, to.y - from.y);
    pointers.set(e.pointerId, to);
    redraw();
  });
  canvas.addEventListener("pointerup", (e) => {
    if (pointers.delete(e.pointerId) && down) tap(pos(e));
  });
  canvas.addEventListener("lostpointercapture", (e) => pointers.delete(e.pointerId));
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? cam.height : 1;
    const action = wheelAction(e.deltaX * unit, e.deltaY * unit, e.ctrlKey || e.metaKey);
    if ("zoom" in action) cam.zoom(action.zoom, { x: e.offsetX, y: e.offsetY });
    else cam.pan(action.dx, action.dy);
    redraw();
  }, { passive: false });

  // macOS Safari sends GestureEvents for a trackpad pinch. On iOS
  // PointerEvents above already account for the two fingers.
  let last = 1;
  canvas.addEventListener("gesturestart", (e) => { e.preventDefault(); last = 1; });
  canvas.addEventListener("gesturechange", (e) => {
    e.preventDefault();
    const g = e as MouseEvent & { scale: number };
    if (!(g.scale > 0)) return;
    if (!pointers.size) {
      const box = canvas.getBoundingClientRect();
      cam.zoom(g.scale / last, { x: g.clientX - box.left, y: g.clientY - box.top });
      redraw();
    }
    last = g.scale;
  });
  canvas.addEventListener("gestureend", (e) => e.preventDefault());
}
