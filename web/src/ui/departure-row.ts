// One departure in a station's list: badge, destination, where or which way, and when. Both maps
// draw their lists with it.
import type { RowView } from "./departures";
import { badgeShape } from "./format";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.textContent = text;
  return e;
}

/** A list item. With a vehicle to show (`pick`) the row is a button; otherwise it is plain text. */
export function departureItem(r: RowView, label: string, pick?: () => void): HTMLElement {
  const b = el(pick ? "button" : "div", `dep tone-${r.tone}`);
  if (b instanceof HTMLButtonElement) {
    b.type = "button";
    b.addEventListener("click", () => pick?.());
  } else b.setAttribute("role", "group");
  b.dataset.dep = r.key;
  b.dataset.agency = r.agency;
  if (r.first === "now") b.classList.add("now");
  b.setAttribute("aria-label", label);
  const badge = el("span", "ln", r.badge);
  badge.dataset.badge = badgeShape(r.badge);
  badge.style.background = r.color;
  badge.style.color = r.textColor;
  const what = el("span", "what");
  // Keep the separator with the route when the boarding point wraps.
  what.append(el("strong", "dep-title", r.title), el("span", "dep-sub", r.sub.replace(" · ", "\u00a0· ")));
  const when = el("span", "when");
  const first = el("span", "first", r.first);
  if (r.live) first.prepend(el("span", "dot"));
  when.append(first);
  if (r.next) when.append(el("small", "", r.next));
  for (const c of [badge, what, when]) c.setAttribute("aria-hidden", "true");
  b.append(badge, what, when);
  const item = el("div", "dep-item");
  item.setAttribute("role", "listitem");
  item.append(b);
  return item;
}

/** Swap a list's rows, keeping its scroll position and the focus on the row that had it. */
export function replaceDepartures(list: HTMLElement, items: HTMLElement[]): void {
  const active = document.activeElement;
  const focused = active instanceof HTMLElement && list.contains(active) ? active.dataset.dep : undefined;
  const scroll = list.scrollTop;
  list.replaceChildren(...items);
  list.scrollTop = scroll;
  if (focused) list.querySelector<HTMLElement>(`[data-dep="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}
