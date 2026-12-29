// The Both / inbound / outbound switch above a station's departures, the same on both maps.
import type { DirectionOption } from "./departures";
import "./directions.css";

export interface DirectionControl {
  root: HTMLElement;
  /** Two options, or none to hide the switch. `chosen` is an index into them, or -1 for both. */
  update: (options: readonly DirectionOption[], chosen: number) => void;
}

function arrow(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", "M12 21V3m-8 8 8-8 8 8");
  svg.append(path);
  return svg;
}

/** Built once and updated in place, so a refresh never takes the keyboard focus off a button. */
export function directionControl(select: (chosen: number) => void): DirectionControl {
  const root = document.createElement("div");
  root.className = "directions";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Direction");
  root.hidden = true;
  let current = -1;
  const buttons = [-1, 0, 1].map((index) => {
    const b = document.createElement("button");
    b.type = "button";
    const icon = index < 0 ? null : arrow();
    const name = document.createElement("span");
    if (index < 0) name.textContent = "Both";
    if (icon) b.append(icon);
    b.append(name);
    // Tapping the chosen direction again goes back to both.
    b.addEventListener("click", () => select(index === current ? -1 : index));
    root.append(b);
    return { b, icon, name, index };
  });
  return {
    root,
    update(options, chosen) {
      root.hidden = options.length === 0;
      current = chosen;
      for (const { b, icon, name, index } of buttons) {
        b.setAttribute("aria-pressed", String(index === chosen));
        const option = options[index];
        if (!option || !icon) continue;
        if (name.textContent !== option.name) name.textContent = option.name;
        icon.style.transform = `rotate(${option.angle}deg)`;
      }
    },
  };
}
