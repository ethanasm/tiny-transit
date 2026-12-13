import type { Place } from "@tms/shared";

export type Step = "from" | "to";

export interface PickerOptions {
  step: Step;
  places: Place[];
  from: Place | null;
  to: Place | null;
  /** One line under the "from" heading, e.g. why location could not pick the origin. */
  note: string | null;
  /** Offered on the "from" step when the browser can locate the user. */
  onUseLocation: (() => void) | null;
  onDone: (from: Place, to: Place | null) => void;
  /** After choosing an origin, continue to the destination (true) or stop (false). */
  thenTo?: boolean;
}

/** Stations first, in the order the data lists them, then the stops between them by name. */
export function orderPlaces(places: Place[]): Place[] {
  const stations = places.filter((p) => p.station);
  const others = places.filter((p) => !p.station).sort((a, b) => a.name.localeCompare(b.name));
  return [...stations, ...others];
}

/** A full-height list of places. Choosing the origin moves on to the destination. */
export function openPicker(parent: HTMLElement, o: PickerOptions): () => void {
  const back = document.createElement("div");
  back.className = "picker-back";
  const dlg = document.createElement("div");
  dlg.className = "picker";
  dlg.setAttribute("role", "dialog");
  dlg.setAttribute("aria-modal", "true");
  back.append(dlg);
  parent.append(back);
  let from = o.from;

  const close = () => {
    back.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  document.addEventListener("keydown", onKey);
  back.addEventListener("click", (e) => {
    if (e.target === back) close();
  });

  const show = (step: Step) => {
    dlg.replaceChildren();
    const head = document.createElement("div");
    head.className = "picker-head";
    const h = document.createElement("h2");
    h.id = "picker-title";
    h.textContent = step === "from" ? "Where are you starting?" : "Where to?";
    dlg.setAttribute("aria-labelledby", h.id);
    const x = document.createElement("button");
    x.type = "button";
    x.className = "close";
    x.textContent = "Close";
    x.addEventListener("click", close);
    head.append(h, x);
    dlg.append(head);
    if (step === "to" && from) {
      const p = document.createElement("p");
      p.className = "picker-note";
      p.textContent = `From ${from.name}`;
      dlg.append(p);
    }
    if (step === "from" && o.note) {
      const p = document.createElement("p");
      p.className = "picker-note";
      p.textContent = o.note;
      dlg.append(p);
    }
    const list = document.createElement("div");
    list.className = "places";
    if (step === "from" && o.onUseLocation) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "place locate";
      b.textContent = "Nearest to me";
      b.addEventListener("click", () => {
        close();
        o.onUseLocation!();
      });
      list.append(b);
    }
    for (const place of orderPlaces(o.places)) {
      if (step === "to" && from && place.id === from.id) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.className = `place${place.station ? " station" : ""}`;
      const current = step === "from" ? o.from : o.to;
      if (current?.id === place.id) b.setAttribute("aria-current", "true");
      b.textContent = place.name;
      b.addEventListener("click", () => {
        if (step === "from") {
          from = place;
          if (o.thenTo ?? true) {
            show("to");
            return;
          }
          close();
          o.onDone(place, o.to && o.to.id !== place.id ? o.to : null);
        } else {
          close();
          o.onDone(from!, place);
        }
      });
      list.append(b);
    }
    dlg.append(list);
    (list.querySelector("button") as HTMLButtonElement | null)?.focus({ preventScroll: true });
  };
  show(o.step === "to" && !from ? "from" : o.step);
  return close;
}
