import type { LineInfo, TripOption, VehicleInfo } from "@tms/shared";
import { type Freshness, REGIONAL_LIVE_SECONDS } from "../vehicles/freshness";
import { agencies, iconURL, regional } from "../map/agencies";
import type { Pt } from "../map/view";
import type { RegionalBus } from "../vehicles/regional";
import { ageText, badgeLabel, badgeShape, clockTime } from "./format";

export { ageText, clockTime };

// ---------- the model: plain strings, tested without a DOM ----------

export interface CardStop {
  placeId: string;
  name: string;
  /** "now", "3 min", or "~3 min" on All SF. */
  minutes: string;
  /** "9:41", or "~9:41" for an estimated train. */
  clock: string;
  /** Tapping it plans a trip there on this vehicle. */
  rideable: boolean;
}

/** The whole line in the vehicle's direction, listed under the next stops. Market Street has the part on its map. */
export interface CardLine {
  stops: { placeId: string; name: string }[];
  /** False when the direction is unknown, so the stops are in no particular order. */
  ordered: boolean;
  /** Only the stops on Market Street's map are listed. */
  onMap?: boolean;
  /** Vehicles in front on the same line and following it, nearest first. */
  ahead: string[];
  behind: string[];
  /** The vehicle to go back to, after stepping along the line from it. */
  back?: { id: string; text: string; where: string };
}

/** The way back to the vehicle whose card was opened first, unless this is it or it has gone. */
export function backTo(opened: string | undefined, id: string, kind: string, near: Pick<CardLine, "ahead" | "behind">): CardLine["back"] {
  if (!opened || opened === id) return;
  const ahead = near.ahead.indexOf(opened) + 1, behind = near.behind.indexOf(opened) + 1;
  return { id: opened, text: `Back to the ${kind} you opened`, where: ahead ? `${ahead} ahead` : behind ? `${behind} behind` : "" };
}

export interface CardModel {
  vehicleId: string;
  badge: string;
  /** The badge for screen readers, when the title leaves the line out. */
  badgeName?: string;
  /** A regional operator's mark, drawn in the badge. */
  icon?: string;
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
  /** Over the stops, when they are not simply the next ones. */
  stopsTitle?: string;
  /** Tapping any stop finds it on the map: no trip can be planned on this vehicle. */
  findStops?: boolean;
  line?: CardLine;
  /** Under the stop list: "Leaves the map after Embarcadero", "2 more stops on the map", or "". */
  footer: string;
  /** No stop predictions to list: say why. */
  noStops: string;
  /** Set when this vehicle is one of the trip options on screen. */
  yours: { text: string; tripId: string } | null;
  following: boolean;
}

export const KIND: Record<string, string> = { metro: "train", streetcar: "streetcar", cablecar: "cable car", bus: "bus", bart: "train" };

export interface CardInput {
  info: VehicleInfo;
  line: LineInfo | undefined;
  fresh: Freshness;
  /** False once the vehicle has dropped out of the feed. */
  reporting: boolean;
  /** Still outside the corridor: it makes stops first that are not in `info`. */
  beyond?: boolean;
  where: string;
  now: number;
  /** The trip options on screen, to spot this vehicle among them. */
  options: TripOption[];
  /** Places a stop tap may plan a trip to. */
  rideable: (placeId: string) => boolean;
  following: boolean;
  /** Its line. Once the vehicle has gone, only the way back is left of it. */
  along?: CardLine;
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
    ...(c.beyond && { stopsTitle: "Stops on the map" }),
    footer,
    noStops,
    yours,
    following: c.following && c.reporting,
    ...(c.along && { line: c.along }),
  };
}

export function regionalCard(bus: RegionalBus, now: number, following: boolean): CardModel {
  const live = now - bus.time < REGIONAL_LIVE_SECONDS;
  const age = ageText(now - bus.time);
  return {
    vehicleId: bus.id, badge: bus.line, icon: iconURL(bus.agency), color: regional[bus.agency].color, textColor: "#fff",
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
const CLOSE = ["M6 6l12 12M18 6L6 18"];
const CHEVRON = ["M9 6l6 6l-6 6"];
const DOWN = ["M6 9l6 6l6-6"];
const BACK = ["M9 14l-5-5l5-5", "M4 9h10a6 6 0 0 1 0 12h-3"];

export interface CardHandlers {
  onClose: () => void;
  onFollow: () => void;
  onRideTo: (placeId: string) => void;
  onYours?: (tripId: string) => void;
  onFindStop?: (placeId: string) => void;
  onVehicle?: (vehicleId: string) => void;
}

/** The part of the page a popover may use, and how much of its right edge to leave clear. */
export interface CardArea {
  left: number;
  top: number;
  width: number;
  height: number;
  clearRight: number;
}

/** The note along the top of the map needs this much; a card beside its vehicle keeps below it. */
export const NOTE_ROOM = 40;
/** The credit along the bottom of the map needs this much, with a gap. */
const CREDIT_ROOM = 56;

let cards = 0;

/**
 * Tap any vehicle: what it is, how sure we are of where it is, where it stops next. Takes the
 * bottom-sheet slot while open. Rebuilt from a model at most twice a second, only on change.
 */
export class VehicleCard {
  readonly root: HTMLElement;
  private readonly head = el("div", "vc-head");
  private readonly body = el("div", "vc-body");
  private readonly foot = el("div", "vc-foot-bar");
  private readonly titleId = `vcard-title-${++cards}`;
  /** The whole line is showing. */
  private expanded = false;
  private key = "";
  private openId: string | null = null;
  private pressed = false;

  constructor(
    parent: HTMLElement,
    private readonly handlers: CardHandlers,
  ) {
    this.root = el("section", "vcard");
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-labelledby", this.titleId);
    this.root.hidden = true;
    // Rebuilding under a finger can swallow its click: hold off while one is down.
    this.root.addEventListener("pointerdown", () => (this.pressed = true));
    for (const ev of ["pointerup", "pointercancel", "pointerleave"]) this.root.addEventListener(ev, () => (this.pressed = false));
    this.root.append(this.head, this.body, this.foot);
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
    if (fresh) this.expanded = false;
    this.key = key;
    this.root.hidden = false;
    this.root.style.setProperty("--line", m.color);
    this.root.style.setProperty("--line-text", m.textColor);
    this.root.dataset.status = m.status;
    this.root.dataset.vehicle = m.vehicleId;

    const focused = this.root.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;
    const title = this.renderHead(m);
    this.renderBody(m);
    this.foot.replaceChildren();
    if (m.status !== "gone") {
      const follow = this.button(`vc-follow d-btn wide${m.following ? " quiet" : ""}`, "follow", () => this.handlers.onFollow());
      follow.textContent = m.following ? "Stop following" : "Follow on the map";
      this.foot.append(follow);
    }

    if (fresh) {
      this.openId = m.vehicleId;
      this.body.scrollTop = this.root.scrollTop = 0;
      title.focus({ preventScroll: true });
    } else if (focused) {
      // Keep keyboard focus on the same control across a rebuild.
      this.root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
  }

  /** Put the card beside its vehicle with a notch pointing at it, or park it top right when that is off the map (null). */
  placeBeside(at: Pt | null, area: CardArea): void {
    // With no room for it beside a vehicle in the middle of the open map, the card takes the panel's place.
    if (area.width < 2 * (340 + 30 + 8)) return this.unplace();
    const el = this.root;
    el.style.maxHeight = `${area.height - 16 - CREDIT_ROOM}px`;
    const W = el.offsetWidth;
    const H = el.offsetHeight;
    const right = area.left + area.width - area.clearRight;
    let left: number;
    let top = 16;
    let side = "none";
    if (at) {
      const x = area.left + at.x;
      const gap = 30;
      side = x + gap + W <= right ? "right" : "left";
      left = side === "right" ? x + gap : x - gap - W;
      // Room on neither side: over its vehicle rather than over the panel.
      if (left < area.left + 8) {
        side = "none";
        left = area.left + 8;
      }
      top = Math.max(16, Math.min(at.y - 56, area.height - H - CREDIT_ROOM));
      el.style.setProperty("--notch-y", `${Math.min(Math.max(22, at.y - top), H - 22)}px`);
    } else left = right - 8 - W;
    if (el.dataset.side !== side) el.dataset.side = side;
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(area.top + top)}px`;
  }

  /** Back to where the style sheet puts it. */
  unplace(): void {
    if (!this.root.dataset.side) return;
    delete this.root.dataset.side;
    this.root.style.removeProperty("left");
    this.root.style.removeProperty("top");
    this.root.style.removeProperty("max-height");
  }

  /** `focus` names the control, so a rebuild can hand the keyboard focus on. */
  private button(cls: string, focus: string, tap: () => void): HTMLButtonElement {
    const b = el("button", cls);
    b.type = "button";
    b.dataset.focus = focus;
    b.addEventListener("click", tap);
    return b;
  }

  private renderHead(m: CardModel): HTMLElement {
    const badge = el("span", "vc-badge", m.badge);
    badge.dataset.badge = badgeShape(m.badge);
    if (m.icon) {
      const mark = new Image(22, 22);
      mark.alt = "";
      mark.src = m.icon;
      badge.prepend(mark);
      badge.dataset.badge = "regional";
    }
    if (m.badgeName) {
      badge.setAttribute("role", "img");
      badge.setAttribute("aria-label", m.badgeName);
      badge.id = `${this.titleId}-line`;
    } else badge.setAttribute("aria-hidden", "true");
    this.root.setAttribute("aria-labelledby", `${m.badgeName ? `${badge.id} ` : ""}${this.titleId}`);
    const titles = el("div", "vc-titles");
    const h = el("h2", undefined, m.title);
    h.id = this.titleId;
    h.tabIndex = -1;
    titles.append(h, el("p", "vc-sub", m.subtitle));
    const close = this.button("vc-close d-icon", "close", () => this.handlers.onClose());
    close.setAttribute("aria-label", "Close");
    close.append(icon(CLOSE));
    this.head.replaceChildren(badge, titles, close);
    return h;
  }

  private renderBody(m: CardModel): void {
    const status = el("div", "vc-status");
    const line1 = el("p", "vc-state");
    line1.append(el("span", "vc-dot"), document.createTextNode(m.statusText));
    status.append(line1);
    if (m.where) status.append(el("p", "vc-where", m.where));
    if (m.statusNote) status.append(el("p", "vc-note", m.statusNote));

    const parts: HTMLElement[] = [];
    if (m.line?.back) {
      // First, so it is in sight on a phone without scrolling.
      const { id, text, where } = m.line.back;
      const b = this.button("vc-back", "back", () => this.handlers.onVehicle?.(id));
      b.append(icon(BACK, 18), el("span", undefined, text));
      if (where) b.append(el("small", undefined, where));
      parts.push(b);
    }
    if (m.yours) {
      const { text, tripId } = m.yours;
      const y = this.button("vc-yours", "yours", () => this.handlers.onYours?.(tripId));
      const txt = el("span", "vc-yours-text");
      txt.append(el("strong", undefined, "Your ride"), el("span", undefined, text));
      y.append(txt, icon(CHEVRON, 16));
      parts.push(y);
    }
    parts.push(status);

    if (m.stops.length) {
      const top = el("div", "vc-stops-head");
      top.append(el("h3", undefined, m.stopsTitle ?? "Next stops"));
      if (m.findStops) top.append(el("span", undefined, "Tap one to find it on the map"));
      else if (m.stops.some((s) => s.rideable)) top.append(el("span", undefined, "Tap one to ride there"));
      const list = el("ol", "vc-stops");
      m.stops.forEach((s, i) => {
        const li = el("li", i === 0 ? "next" : undefined);
        const tap = m.findStops ? this.handlers.onFindStop : s.rideable ? this.handlers.onRideTo : undefined;
        const inner = tap ? this.button("vc-stop", s.placeId, () => tap(s.placeId)) : el("div", "vc-stop");
        if (tap) {
          const when = s.minutes === "now" ? "now" : `in ${s.minutes.replace("~", "about ")}`;
          inner.setAttribute("aria-label", `${m.findStops ? `Find ${s.name} on the map` : `Ride to ${s.name}`}, ${when}`);
        }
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
    if (m.line) parts.push(...this.lineParts(m.line));
    const rows = [".vc-ahead", ".vc-behind"];
    const along = rows.map((row) => this.body.querySelector(row)?.scrollLeft ?? 0);
    this.body.replaceChildren(...parts);
    if (m.vehicleId !== this.openId) return;
    rows.forEach((row, i) => {
      const e = this.body.querySelector(row);
      if (e) e.scrollLeft = along[i]!;
    });
  }

  private lineParts({ stops, ordered, onMap, ahead, behind }: CardLine): HTMLElement[] {
    const parts: HTMLElement[] = [];
    const near = el("div", "vc-near");
    for (const [side, ids] of [["ahead", ahead], ["behind", behind]] as const) {
      if (!ids.length) continue;
      const words = side === "ahead" ? "ahead of it" : "behind it";
      const row = el("div", `vc-${side}`);
      row.append(el("span", undefined, `${ids.length} ${words}`));
      ids.forEach((id, i) => {
        const b = this.button("", `${side}:${id}`, () => this.handlers.onVehicle?.(id));
        b.textContent = String(i + 1);
        b.setAttribute("aria-label", `Vehicle ${i + 1} ${words}`);
        row.append(b);
      });
      near.append(row);
    }
    if (near.childElementCount) parts.push(near);
    if (!stops.length) {
      if (!onMap) parts.push(el("p", "vc-empty", "Stop list unavailable"));
      return parts;
    }
    const all = el("ol", `vc-all-stops${ordered ? "" : " unordered"}`);
    all.setAttribute("aria-label", ordered ? "Stops in travel order" : "Stops on this line");
    all.hidden = !this.expanded;
    all.append(...stops.map((s) => {
      const li = el("li");
      const b = this.button("", `all:${s.placeId}`, () => this.handlers.onFindStop?.(s.placeId));
      b.textContent = s.name;
      li.append(b);
      return li;
    }));
    const toggle = this.button("vc-all", "all", () => {
      this.expanded = !this.expanded;
      all.hidden = !this.expanded;
      toggle.setAttribute("aria-expanded", String(this.expanded));
    });
    toggle.setAttribute("aria-expanded", String(this.expanded));
    toggle.append(el("span", undefined, (stops.length === 1 ? "1 stop" : `All ${stops.length} stops`) + (onMap ? " on the map" : "")));
    if (!ordered) toggle.append(el("small", undefined, "Direction unknown"));
    toggle.append(icon(DOWN, 18));
    parts.push(toggle, all);
    return parts;
  }
}
