import { type Lighting, isNight } from "../map/lighting";
import { styleControl, type StyleOptions } from "./style";

const icons = {
  auto: '<circle cx="12" cy="12" r="9"/><path fill="currentColor" d="M12 3a9 9 0 0 0 0 18z"/>',
  day: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  night: '<path d="M20.5 15A9 9 0 0 1 9 3.5 9 9 0 1 0 20.5 15Z"/><path d="M17 3v5m-2.5-2.5h5"/>',
};
const icon = (mode: Lighting) => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[mode]}</svg>`;
const key = "mapLighting";

export function lightingControl(app: HTMLElement, setNight: (night: boolean) => void, styles: StyleOptions): HTMLElement {
  let mode: Lighting = "auto";
  try {
    const saved = localStorage.getItem(key);
    if (saved === "day" || saved === "night") mode = saved;
  } catch { /* Storage may be blocked. Keep the choice for this session. */ }

  const wrap = document.createElement("div");
  wrap.className = "lighting";
  const button = document.createElement("button");
  button.className = "lighting-toggle";
  button.setAttribute("aria-controls", "map-lighting");
  button.setAttribute("aria-expanded", "false");
  const panel = document.createElement("div");
  panel.id = "map-lighting";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Map style and lighting");
  panel.innerHTML = "<strong>Map lighting</strong><p>Auto follows sunrise and sunset in San Francisco.</p>";
  const choices = document.createElement("div");
  choices.setAttribute("role", "group");
  choices.setAttribute("aria-label", "Map lighting");
  panel.append(choices);
  styleControl(panel, button, styles);
  const refresh = () => {
    const night = isNight(mode, Date.now());
    setNight(night);
    const active = mode === "auto" ? `Auto (${night ? "night" : "day"})` : mode;
    button.setAttribute("aria-label", `Map style and lighting, ${active}`);
    button.title = "Map style and lighting";
    button.innerHTML = icon(night ? "night" : "day");
    for (const child of choices.children) child.setAttribute("aria-pressed", String(child.id === `light-${mode}`));
  };
  const open = (show: boolean) => {
    panel.hidden = !show;
    button.setAttribute("aria-expanded", String(show));
    if (show) panel.querySelector<HTMLButtonElement>('.style-choices [aria-pressed="true"]')?.focus();
  };
  for (const option of ["auto", "day", "night"] as const) {
    const b = document.createElement("button");
    b.id = `light-${option}`;
    b.innerHTML = icon(option) + option[0]!.toUpperCase() + option.slice(1);
    b.onclick = () => {
      mode = option;
      try { localStorage.setItem(key, mode); } catch { /* Session only. */ }
      refresh();
      open(false);
      button.focus();
    };
    choices.append(b);
  }
  button.onclick = () => open(panel.hidden === true);
  app.addEventListener("pointerdown", (e) => {
    if (!panel.hidden && !wrap.contains(e.target as Node)) open(false);
  });
  wrap.addEventListener("focusout", (e) => {
    if (e.relatedTarget && !wrap.contains(e.relatedTarget as Node)) open(false);
  });
  wrap.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) {
      e.stopPropagation();
      open(false);
      button.focus();
    }
  });
  wrap.append(button, panel);
  refresh();
  setInterval(() => { if (mode === "auto" && !document.hidden) refresh(); }, 60_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  return wrap;
}
