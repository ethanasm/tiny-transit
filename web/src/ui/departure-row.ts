// One departure in a station's list: badge, destination, where from, the times after it, and the minutes to the first. Both maps
// draw their lists with it.
import type { RowView } from "./departures";
import { badgeShape } from "./format";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.textContent = text;
  return e;
}

/** Market Street's rows, whose words the iPhone app shares, said the way All SF's list says them. */
export function asListed<R extends RowView>(r: R): R {
  const sure = r.tone === "live" ? "" : r.tone;
  return { ...r, first: r.first === "now" ? "Now" : r.first, next: [r.next.startsWith("then") ? `${r.next} min` : "", sure].filter(Boolean).join(", ") };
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
  if (/^(now|~?[01] min)$/i.test(r.first)) b.classList.add("now");
  b.setAttribute("aria-label", label);
  const badge = el("span", "ln", r.badge);
  badge.dataset.badge = badgeShape(r.badge);
  badge.style.background = r.color;
  badge.style.color = r.textColor;
  const what = el("span", "what");
  what.append(el("strong", "dep-title", r.title));
  // Keep the separator with the route when the boarding point wraps.
  if (r.sub) what.append(el("span", "dep-sub", r.sub.replace(" · ", "\u00a0· ")));
  const next = r.next && r.next[0]!.toUpperCase() + r.next.slice(1);
  if (next) what.append(el("span", "dep-next", next));
  const when = el("span", "when");
  const [, number, unit] = /^(~?\d+) (min)$/.exec(r.first) ?? [];
  when.append(el("span", "first", number ?? r.first));
  if (unit) when.append(el("small", "", unit));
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
