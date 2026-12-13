import type { LineInfo, TripOption } from "@tms/shared";

export interface Row {
  option: TripOption;
  line: LineInfo | undefined;
  where: string;
  minutes: number;
}

export interface SheetModel {
  title: string;
  subtitle: string;
  rows: Row[];
  selectedTripId: string | null;
  following: boolean;
  /** Shown instead of rows when there is nothing to list. */
  empty: { text: string; action?: string } | null;
}

const KIND: Record<string, string> = { metro: "train", streetcar: "car", cablecar: "car", bus: "bus" };
const STATUS: Record<TripOption["status"], string> = { live: "live", estimated: "est.", assigned: "assigned" };

export function badgeLabel(o: { agency: string; line: string }): string {
  return o.agency === "bart" ? "BART" : o.line;
}

export function rowTitle(o: TripOption, line: LineInfo | undefined): string {
  if (o.agency === "bart") return `${line?.line ?? o.line} to ${o.headsign}`;
  const name = line?.name ?? o.line;
  const kind = KIND[line?.mode ?? "bus"] ?? "vehicle";
  return o.vehicleLabel ? `${name} · ${kind} ${o.vehicleLabel}` : `${name} to ${o.headsign}`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** The bottom sheet: up to four trip options, each a button that selects its vehicle. */
export class Sheet {
  readonly root: HTMLElement;
  private h1: HTMLElement;
  private sub: HTMLElement;
  private list: HTMLElement;
  private key = "";

  constructor(
    parent: HTMLElement,
    private readonly handlers: { onPick: (tripId: string) => void; onEmptyAction: () => void },
  ) {
    this.root = el("section", "sheet");
    this.root.setAttribute("aria-label", "Ways to go");
    this.root.append(el("div", "grab"));
    this.h1 = el("h1");
    this.sub = el("p", "sub");
    this.list = el("div", "rows");
    this.list.setAttribute("role", "list");
    this.root.append(this.h1, this.sub, this.list);
    parent.append(this.root);
  }

  render(m: SheetModel): void {
    const key = JSON.stringify([m.title, m.subtitle, m.selectedTripId, m.following, m.empty, m.rows.map((r) => [r.option.tripId, r.where, r.minutes, r.option.status])]);
    if (key === this.key) return;
    this.key = key;
    this.h1.textContent = m.title;
    this.sub.textContent = m.subtitle;
    this.sub.hidden = !m.subtitle;
    this.list.replaceChildren();
    if (m.empty) {
      const box = el("div", "empty");
      box.append(el("p", undefined, m.empty.text));
      if (m.empty.action) {
        const b = el("button", "primary", m.empty.action);
        b.type = "button";
        b.addEventListener("click", () => this.handlers.onEmptyAction());
        box.append(b);
      }
      this.list.append(box);
      return;
    }
    for (const r of m.rows) this.list.append(this.row(r, r.option.tripId === m.selectedTripId, m.following));
  }

  private row(r: Row, on: boolean, following: boolean): HTMLElement {
    const o = r.option;
    const b = el("button", `row${on ? " on" : ""}`);
    b.type = "button";
    b.setAttribute("role", "listitem");
    b.setAttribute("aria-pressed", String(on));
    b.dataset.trip = o.tripId;
    b.dataset.status = o.status;
    const ln = el("span", "ln", badgeLabel(o));
    ln.style.background = r.line?.color ?? "#5b6272";
    ln.style.color = r.line?.textColor ?? "#ffffff";
    const mid = el("span", "what");
    mid.append(el("strong", undefined, rowTitle(o, r.line)));
    // "Following" only when it still fits on one line; the highlighted row already says it.
    const where = on && following && o.status !== "assigned" && r.where.length <= 28 ? `Following · ${r.where}` : r.where;
    mid.append(el("em", undefined, where));
    const min = el("span", "min", String(r.minutes));
    min.append(el("small", `st-${o.status}`, `min · ${STATUS[o.status]}`));
    b.append(ln, mid, min);
    b.addEventListener("click", () => this.handlers.onPick(o.tripId));
    return b;
  }
}
