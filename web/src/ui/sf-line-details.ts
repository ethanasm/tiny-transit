import type { LineSelection } from "@tms/shared";
import type { Fix, Label } from "../map/sf";

// Keep the list stable across polls, even while the rider is scrolling it.
// Followers also have a list entry so a cluster or an offscreen bus is reachable.
export function lineDetails(card: HTMLElement, follow: (id: string) => void, locate: (stop: Label) => void) {
  const details = document.createElement("details");
  details.className = "sf-line-details";
  const summary = document.createElement("summary");
  const list = document.createElement("div");
  list.className = "sf-route-list";
  const vehicles = document.createElement("div");
  vehicles.className = "sf-behind";
  const stops = document.createElement("ol");
  const notice = document.createElement("span");
  notice.className = "sf-line-notice";
  list.append(vehicles, stops);
  details.append(summary, list);
  card.append(details, notice);
  let current = "", order = "", trailing = "";
  function item(text: string, tap: () => void) {
    const button = document.createElement("button");
    button.textContent = text;
    button.onclick = () => {
      details.open = false;
      tap();
      summary.focus({ preventScroll: true });
    };
    return button;
  }
  return (fix?: Fix, selection?: LineSelection) => {
    if (current !== fix?.id) {
      details.open = false;
      list.scrollTop = 0;
      current = fix?.id ?? "";
    }
    details.hidden = !selection || !(selection.stops.length || selection.ids.length);
    notice.hidden = !fix || !details.hidden;
    const n = selection?.stops.length ?? 0;
    const count = n ? `${n} stop${n === 1 ? "" : "s"}` : "Stop list unavailable";
    const known = selection && selection.direction >= 0;
    const text = selection ? `${count} · ${known ? selection.ids.length + " following" : "Direction unknown"}` : count;
    const target = details.hidden ? notice : summary;
    if (target.textContent !== text) target.textContent = text;
    if (!selection) return;
    stops.classList.toggle("unordered", !known);
    stops.setAttribute("aria-label", known ? "Stops in travel order" : "Stops on this line");
    const ids = JSON.stringify(selection.ids);
    if (ids !== trailing) {
      trailing = ids;
      vehicles.hidden = !selection.ids.length;
      vehicles.replaceChildren("Following", ...selection.ids.map((id, i) => {
        const button = item(String(i + 1), () => follow(id));
        button.setAttribute("aria-label", `Following vehicle ${i + 1}`);
        return button;
      }));
    }
    const key = JSON.stringify(selection.stops);
    if (key !== order) {
      order = key;
      stops.replaceChildren(...selection.stops.map(stop => {
        const row = document.createElement("li");
        row.append(item(stop.name, () => locate(stop)));
        return row;
      }));
    }
  };
}
