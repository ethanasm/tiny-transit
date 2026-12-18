import type { LineInfo, TripOption, VehicleInfo } from "@tms/shared";
import { type Freshness, LIVE_SECONDS } from "../vehicles/freshness";
import { agencies, regional } from "../map/agencies";
import type { RegionalBus } from "../vehicles/regional";
import { ageText, badgeLabel, badgeShape, clockTime } from "./format";

export { ageText, clockTime };

// ---------- the model: plain strings, tested without a DOM ----------

export interface CardStop {
  placeId: string;
  name: string;
  /** "now", "3 min". */
  minutes: string;
  /** "9:41", or "~9:41" for an estimated train. */
  clock: string;
  /** Tapping it plans a trip there on this vehicle. */
  rideable: boolean;
}

export interface CardModel {
  vehicleId: string;
  badge: string;
  color: string;
  textColor: string;
  title: string;
  subtitle: string;
  status: "live" | "faded" | "estimated" | "gone";
  statusText: string;
  /** One more sentence under the status, or "". */
  statusNote: string;
  where: string;
  stops: CardStop[];
  /** Under the stop list: "Leaves the map after Embarcadero", "2 more stops on the map", or "". */
  footer: string;
  /** No stop predictions to list: say why. */
  noStops: string;
  /** Set when this vehicle is one of the trip options on screen. */
  yours: { text: string; tripId: string } | null;
  following: boolean;
}

const KIND: Record<string, string> = { metro: "train", streetcar: "streetcar", cablecar: "cable car", bus: "bus", bart: "train" };

export interface CardInput {
  info: VehicleInfo;
  line: LineInfo | undefined;
  fresh: Freshness;
  /** False once the vehicle has dropped out of the feed. */
  reporting: boolean;
  where: string;
  now: number;
  /** The trip options on screen, to spot this vehicle among them. */
  options: TripOption[];
  /** Places a stop tap may plan a trip to. */
  rideable: (placeId: string) => boolean;
  following: boolean;
}

export function cardModel(c: CardInput): CardModel {
  const { info, line, now } = c;
  const bart = info.agency === "bart";
  const kind = KIND[line?.mode ?? (bart ? "bart" : "bus")] ?? "vehicle";
  const label = info.label || (!bart ? info.vehicleId.replace(/^\w+:/, "") : "");
  const parts = [info.headsign ? `To ${info.headsign}` : "", info.direction ?? "", bart ? `${info.cars} cars` : label ? `${kind} ${label}` : ""];

  let status: CardModel["status"] = c.reporting ? c.fresh : "gone";
  let statusText = "";
  let statusNote = "";
  const age = ageText(now - info.fixTime);
  if (status === "gone") {
    statusText = "No longer reporting";
    statusNote = "It has dropped out of the live feed, maybe at the end of its run.";
  } else if (status === "estimated") {
    statusText = `Estimated · updated ${age}`;
    statusNote = "The dashed outline marks an estimated position. BART provides arrival predictions, and Muni reports GPS positions.";
  } else if (status === "faded") {
    statusText = `Last seen ${age}`;
    statusNote = "It may have moved on since.";
  } else {
    status = "live";
    statusText = `Live · position ${age}`;
  }

  const stops: CardStop[] = c.reporting
    ? info.nextStops.map((s) => {
        const min = Math.max(0, Math.floor((s.at - now) / 60));
        return {
          placeId: s.placeId,
          name: s.placeName,
          minutes: min === 0 ? "now" : `${min} min`,
          clock: `${bart ? "~" : ""}${clockTime(s.at)}`,
          rideable: c.rideable(s.placeId),
        };
      })
    : [];

  let footer = "";
  if (stops.length && info.moreStops > 0) footer = `${info.moreStops} more ${info.moreStops === 1 ? "stop" : "stops"} on the map, to ${info.lastOnMap}`;
  else if (stops.length && info.lastOnMap) footer = `Leaves the map after ${info.lastOnMap}`;

  const noStops = !c.reporting
    ? ""
    : info.tripId === null
      ? "No stop predictions for this one right now."
      : stops.length === 0
        ? "No more stops on the map: it's on its way out."
        : "";

  const mine = c.options.find((o) => o.vehicleId === info.vehicleId && o.status !== "assigned");
  let yours: CardModel["yours"] = null;
  if (mine && c.reporting) {
    const min = Math.max(0, Math.floor((mine.boardAt - now) / 60));
    const when = min === 0 ? "now" : `in ${min} min`;
    yours = { tripId: mine.tripId, text: `Board at ${mine.boardStopName || "your stop"} ${when}, arrive ${clockTime(mine.arriveAt)}` };
  }

  return {
    vehicleId: info.vehicleId,
    badge: badgeLabel(info),
    color: line?.color ?? "#5b6272",
    textColor: line?.textColor ?? "#ffffff",
    title: bart ? `${line?.name ?? `${info.line} Line`}` : (line?.name ?? info.line),
    subtitle: parts.filter(Boolean).join(" · "),
    status,
    statusText,
    statusNote,
    where: c.reporting ? c.where : "",
    stops,
    footer,
    noStops,
    yours,
    following: c.following && c.reporting,
  };
}

export function regionalCard(bus: RegionalBus, now: number, following: boolean): CardModel {
  const live = now - bus.time < LIVE_SECONDS;
  const age = ageText(now - bus.time);
  return {
    vehicleId: bus.id, badge: bus.line, color: regional[bus.agency].color, textColor: "#fff",
    title: `${agencies[bus.agency]} ${bus.line}`,
    subtitle: !bus.destination ? "" : /bound$/i.test(bus.destination) ? bus.destination : `To ${bus.destination}`,
    status: live ? "live" : "faded", statusText: live ? `Live · position ${age}` : `Last seen ${age}`,
    statusNote: "", where: "", stops: [], footer: "", noStops: "Stop predictions aren’t available for regional buses.",
    yours: null, following,
  };
}

// ---------- the DOM ----------

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const SVG_NS = "http://www.w3.org/2000/svg";
function icon(paths: string[], size = 16): SVGSVGElement {
  const s = document.createElementNS(SVG_NS, "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("width", String(size));
  s.setAttribute("height", String(size));
  s.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    s.append(p);
  }
  return s;
}
const CROSSHAIR = ["M12 9a3 3 0 1 1 0 6a3 3 0 1 1 0-6z", "M12 2v4M12 18v4M2 12h4M18 12h4"];
const CLOSE = ["M6 6l12 12M18 6L6 18"];
const CHEVRON = ["M9 6l6 6l-6 6"];

export interface CardHandlers {
  onClose: () => void;
  onFollow: () => void;
  onRideTo: (placeId: string) => void;
  onYours: (tripId: string) => void;
}

/**
 * Tap any vehicle: what it is, how sure we are of where it is, where it stops next. Takes the
 * bottom-sheet slot while open. Rebuilt from a model at most twice a second, only on change.
 */
export class VehicleCard {
  readonly root: HTMLElement;
  private key = "";
  private openId: string | null = null;
  private pressed = false;

  constructor(
    parent: HTMLElement,
    private readonly handlers: CardHandlers,
  ) {
    this.root = el("section", "vcard");
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-labelledby", "vcard-title");
    this.root.hidden = true;
    // Rebuilding under a finger can swallow its click: hold off while one is down.
    this.root.addEventListener("pointerdown", () => (this.pressed = true));
    for (const ev of ["pointerup", "pointercancel", "pointerleave"]) this.root.addEventListener(ev, () => (this.pressed = false));
    parent.append(this.root);
  }

  get open(): boolean {
    return !this.root.hidden;
  }

  hide(): void {
    if (this.root.hidden) return;
    this.root.hidden = true;
    this.openId = null;
    this.key = "";
  }

  render(m: CardModel): void {
    const fresh = this.openId !== m.vehicleId;
    const key = JSON.stringify(m);
    if (!fresh && (key === this.key || this.pressed)) return;
    this.key = key;
    this.root.hidden = false;
    this.root.style.setProperty("--line", m.color);
    this.root.style.setProperty("--line-text", m.textColor);
    this.root.dataset.status = m.status;
    this.root.dataset.vehicle = m.vehicleId;

    const head = el("div", "vc-head");
    const badge = el("span", "vc-badge", m.badge);
    badge.dataset.badge = badgeShape(m.badge);
    badge.setAttribute("aria-hidden", "true");
    const titles = el("div", "vc-titles");
    const h = el("h2", undefined, m.title);
    h.id = "vcard-title";
    h.tabIndex = -1;
    titles.append(h, el("p", "vc-sub", m.subtitle));
    const close = el("button", "vc-close");
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.append(icon(CLOSE, 14));
    close.addEventListener("click", () => this.handlers.onClose());
    head.append(badge, titles, close);

    const status = el("div", "vc-status");
    const line1 = el("p", "vc-state");
    line1.append(el("span", "vc-dot"), document.createTextNode(m.statusText));
    status.append(line1);
    if (m.where) status.append(el("p", "vc-where", m.where));
    if (m.statusNote) status.append(el("p", "vc-note", m.statusNote));

    const parts: HTMLElement[] = [head];
    if (m.yours) {
      const y = el("button", "vc-yours");
      y.type = "button";
      const txt = el("span", "vc-yours-text");
      txt.append(el("strong", undefined, "Your ride"), el("span", undefined, m.yours.text));
      y.append(txt, icon(CHEVRON, 16));
      const tripId = m.yours.tripId;
      y.addEventListener("click", () => this.handlers.onYours(tripId));
      parts.push(y);
    }
    parts.push(status);

    if (m.stops.length) {
      const top = el("div", "vc-stops-head");
      top.append(el("h3", undefined, "Next stops"));
      if (m.stops.some((s) => s.rideable)) top.append(el("span", undefined, "Tap one to ride there"));
      const list = el("ol", "vc-stops");
      m.stops.forEach((s, i) => {
        const li = el("li", i === 0 ? "next" : undefined);
        const inner = el(s.rideable ? "button" : "div", "vc-stop");
        if (inner instanceof HTMLButtonElement) {
          inner.type = "button";
          inner.setAttribute("aria-label", `Ride to ${s.name}, ${s.minutes === "now" ? "now" : `in ${s.minutes}`}`);
          inner.addEventListener("click", () => this.handlers.onRideTo(s.placeId));
        }
        inner.dataset.place = s.placeId;
        inner.append(el("span", "vc-pip"), el("span", "vc-name", s.name));
        const when = el("span", "vc-when");
        when.append(el("strong", undefined, s.minutes), el("small", undefined, s.clock));
        inner.append(when);
        li.append(inner);
        list.append(li);
      });
      parts.push(top, list);
      if (m.footer) parts.push(el("p", "vc-foot", m.footer));
    } else if (m.noStops) {
      parts.push(el("p", "vc-empty", m.noStops));
    }

    if (m.status !== "gone") {
      const follow = el("button", `vc-follow${m.following ? " on" : ""}`);
      follow.type = "button";
      follow.setAttribute("aria-pressed", String(m.following));
      follow.append(icon(CROSSHAIR, 16), document.createTextNode(m.following ? "Following" : "Follow"));
      follow.addEventListener("click", () => this.handlers.onFollow());
      parts.push(follow);
    }

    const hadFocus = this.root.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.place ?? document.activeElement?.className : null;
    this.root.replaceChildren(el("div", "grab"), ...parts);
    if (fresh) {
      this.openId = m.vehicleId;
      this.root.classList.remove("enter");
      void this.root.offsetWidth; // restart the slide-in for a new vehicle
      this.root.classList.add("enter");
      h.focus({ preventScroll: true });
    } else if (hadFocus) {
      // Keep keyboard focus on the same control across a rebuild.
      const again = this.root.querySelector<HTMLElement>(`[data-place="${hadFocus}"]`) ?? this.root.querySelector<HTMLElement>(`.${String(hadFocus).split(" ")[0]}`);
      again?.focus({ preventScroll: true });
    }
  }
}
