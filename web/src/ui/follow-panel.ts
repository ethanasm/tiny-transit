// The following view: a panel at the bottom with where to be and by when, a countdown and your
// stops, and a slim corridor rail down the right edge with your vehicle riding it. Drawn from a
// FollowModel (following.ts), at most twice a second, in place.
import { BottomSheet } from "./bottom-sheet";
import { badgeShape } from "./format";
import type { StripStop } from "./strip";
import type { FollowModel } from "./following";

export interface RailModel {
  stops: StripStop[];
  span: [number, number];
  /** Your vehicle on the rail, 0 at the Embarcadero end (top) and 1 at the other. */
  token: { x: number; beyond: boolean } | null;
}

export interface FollowHandlers {
  onRecentre: () => void;
  /** It has another height, or shows or hides. */
  onHeight: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Where on the stop strip, in percent: the stops fill LEAD..100, the approach sits left of them. */
const LEAD = 14;
export function stopX(pos: number, count: number): number {
  if (pos < 0) return Math.max(2, LEAD * (1 + pos));
  return LEAD + (count > 1 ? (Math.min(pos, count - 1) / (count - 1)) * (100 - LEAD) : 0);
}

export class FollowPanel {
  readonly root: HTMLElement;
  readonly rail: HTMLElement;
  private badge = el("span", "ln");
  private kicker = el("p", "fw-kicker");
  private headline = el("h1", "fw-headline");
  private big = el("span", "fw-big");
  private unit = el("span", "fw-unit");
  private status = el("p", "fw-status");
  private statusText = el("span");
  private away = el("span", "fw-away");
  private stopsEl = el("div", "fw-stops");
  private fill = el("span", "fw-fill");
  private token = el("span", "fw-token");
  private tokenText = el("span");
  private recentre = el("button", "fw-recentre d-btn wide");
  private live = el("p", "sr-only");
  private stopKey = "";
  private railKey = "";
  private railToken = el("span", "vr-token");
  private railTrack = el("div", "vr-track");
  private liveText = "";
  private liveAt = 0;

  readonly sheet: BottomSheet;

  constructor(parent: HTMLElement, back: HTMLElement, handlers: FollowHandlers) {
    this.root = el("section", "follow");
    this.root.setAttribute("aria-label", "Your ride");
    this.root.hidden = true;
    const head = el("div", "fw-head");
    const what = el("div", "fw-what");
    what.append(this.kicker, this.headline);
    const count = el("div", "fw-count");
    count.append(this.big, this.unit);
    head.append(this.badge, what, count);
    this.badge.setAttribute("aria-hidden", "true");
    this.status.append(el("span", "dot"), this.statusText, this.away);
    this.stopsEl.setAttribute("aria-hidden", "true");
    this.token.append(this.tokenText, el("span", "fw-token-ping"));
    this.recentre.type = "button";
    this.recentre.textContent = "Show my ride on the map";
    this.recentre.addEventListener("click", () => handlers.onRecentre());
    this.live.setAttribute("aria-live", "polite");
    const body = el("div", "panel-scroll");
    body.append(back, head, this.status, this.stopsEl, this.recentre, this.live);
    this.root.append(body);

    this.rail = el("div", "vrail");
    this.rail.setAttribute("aria-hidden", "true");
    this.rail.hidden = true;
    this.rail.append(this.railTrack);
    parent.append(this.rail, this.root);
    this.sheet = new BottomSheet(this.root, { scroller: () => body, middle: 1, changed: () => handlers.onHeight() });
  }

  get open(): boolean {
    return !this.root.hidden;
  }

  hide(): void {
    this.root.hidden = true;
    this.rail.hidden = true;
  }

  render(m: FollowModel, rail: RailModel | null, opts: { following: boolean; canRecentre: boolean; now: number }): void {
    this.root.hidden = false;
    this.root.dataset.phase = m.phase;
    this.root.dataset.tone = m.status.tone;
    this.root.style.setProperty("--line", m.color);
    this.root.style.setProperty("--line-text", m.textColor);
    set(this.badge, m.badge);
    this.badge.dataset.badge = badgeShape(m.badge);
    set(this.kicker, m.kicker);
    set(this.headline, m.headline);
    set(this.big, m.count);
    set(this.unit, m.unit);
    this.big.hidden = m.count === "";
    set(this.statusText, m.status.text);
    set(this.away, m.at?.label ? ` · ${m.at.label}` : "");
    this.recentre.hidden = opts.following || !opts.canRecentre;
    this.renderStops(m);
    this.renderRail(rail, m);
    // Say it again when the words change, but not every half second as the clock ticks.
    if (m.headline + m.count !== this.liveText && opts.now - this.liveAt > 50) {
      this.liveText = m.headline + m.count;
      this.liveAt = opts.now;
      set(this.live, m.label);
    }
  }

  private renderStops(m: FollowModel): void {
    const n = m.stops.length;
    const key = m.stops.map((s) => `${s.id}:${s.time}:${s.passed}`).join("|");
    if (key !== this.stopKey) {
      this.stopKey = key;
      const labelMids = n - 2 <= 3;
      const rail = el("span", "fw-rail");
      const lead = el("span", "fw-lead");
      const parts: HTMLElement[] = [lead, rail, this.fill];
      m.stops.forEach((s, i) => {
        const pip = el("span", `fw-pip ${s.role}${s.passed ? " passed" : ""}`);
        pip.style.left = `${stopX(i, n)}%`;
        if (s.role !== "mid" || labelMids) {
          const lab = el("span", "fw-pip-name");
          lab.append(el("span", undefined, s.role === "mid" ? s.short : s.name));
          if (s.time) lab.append(el("strong", undefined, s.time));
          pip.append(lab);
        }
        parts.push(pip);
      });
      parts.push(this.token);
      this.stopsEl.replaceChildren(...parts);
    }
    this.token.hidden = m.at === null;
    if (m.at) {
      const x = stopX(m.at.pos, n);
      this.token.style.left = `${x}%`;
      set(this.tokenText, m.badge);
      this.token.dataset.badge = badgeShape(m.badge);
      this.fill.style.width = `${Math.max(0, x - LEAD)}%`;
    } else this.fill.style.width = "0";
  }

  private renderRail(rail: RailModel | null, m: FollowModel): void {
    this.rail.hidden = rail === null;
    if (!rail) return;
    this.rail.style.setProperty("--line", m.color);
    this.rail.style.setProperty("--line-text", m.textColor);
    const key = rail.stops.map((s) => `${s.id}:${s.x}:${s.role}`).join("|");
    if (key !== this.railKey) {
      this.railKey = key;
      const ride = el("span", "vr-ride");
      ride.style.top = `${rail.span[0] * 100}%`;
      ride.style.height = `${(rail.span[1] - rail.span[0]) * 100}%`;
      const dots = rail.stops.map((s) => {
        const d = el("span", `vr-dot ${s.role}`);
        d.style.top = `${s.x * 100}%`;
        return d;
      });
      this.railTrack.replaceChildren(ride, ...dots, this.railToken);
    }
    this.railToken.hidden = !rail.token;
    if (rail.token) {
      this.railToken.style.top = `${rail.token.x * 100}%`;
      this.railToken.classList.toggle("beyond", rail.token.beyond);
      set(this.railToken, m.badge);
      this.railToken.dataset.badge = badgeShape(m.badge);
    }
  }
}

function set(e: HTMLElement, text: string): void {
  if (e.textContent !== text) e.textContent = text;
}
