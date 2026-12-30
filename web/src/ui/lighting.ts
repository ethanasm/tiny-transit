import { agencies, iconURL, muniModes, muniTypes, type MapAgency, type MapFilter } from "../map/agencies";
import { type Lighting, isNight } from "../map/lighting";

const icons = {
  auto: '<circle cx="12" cy="12" r="9"/><path fill="currentColor" d="M12 3a9 9 0 0 0 0 18z"/>',
  day: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  night: '<path d="M20.5 15A9 9 0 0 1 9 3.5 9 9 0 1 0 20.5 15Z"/><path d="M17 3v5m-2.5-2.5h5"/>',
};
const icon = (mode: Lighting) => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[mode]}</svg>`;
const key = "mapLighting";

const description: Record<Exclude<MapAgency, "muni">, string> = {
  bart: "Trains",
  caltrain: "All SF only",
  ggt: "Regional buses",
  samtrans: "Regional buses",
};

function agencyIcon(id: MapAgency) {
  if (id === "ggt" || id === "samtrans") return `<img width="30" height="30" alt="" src="${iconURL(id)}">`;
  const inside = id === "muni"
    ? '<rect x="5" y="3" width="14" height="16" rx="3"/><path d="M5 7h14M5 14h14M8 19v2m8-2v2M8 16.5h1m6 0h1"/>'
    : '<rect x="5" y="3" width="14" height="15" rx="4"/><path d="M5 7h14M5 13h14M12 7v6M9 18l-3 3m9-3 3 3M8 15.5h1m6 0h1"/>';
  const glyph = id === "caltrain" ? "CT" : `<svg viewBox="0 0 24 24">${inside}</svg>`;
  return `<span class="agency-mark ${id}" aria-hidden="true">${glyph}</span>`;
}

export function mapSettings(app: HTMLElement, hidden: Set<MapFilter>, onChange: () => void, setNight: (night: boolean) => void): HTMLElement {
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
  button.setAttribute("aria-haspopup", "dialog");
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h3m5 0h10M3 12h10m5 0h3M3 18h3m5 0h10"/><circle cx="8.5" cy="6" r="2.5"/><circle cx="15.5" cy="12" r="2.5"/><circle cx="8.5" cy="18" r="2.5"/></svg>';
  button.setAttribute("aria-expanded", "false");
  const panel = document.createElement("div");
  panel.id = "map-lighting";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Map settings");
  panel.innerHTML = `
    <section aria-label="Vehicles and services">
      <header><strong>Vehicles and services</strong><button type="button">Show all</button></header>
      <div class="muni-row">
        <button type="button" aria-label="Muni vehicle types" aria-describedby="agency-muni" aria-controls="muni-types" aria-expanded="false">
          ${agencyIcon("muni")}<span>Muni<small id="agency-muni"></small></span>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>
        </button>
        <button type="button" role="checkbox" aria-label="Muni" aria-describedby="agency-muni" aria-controls="muni-types">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/><path d="M5 12h14"/></svg>
        </button>
      </div>
      <div id="muni-types" role="group" aria-label="Muni vehicle types" hidden></div>
      <p>Filters apply to both maps, arrivals and trip options. On All SF, zoom in for streetcars, cable cars and buses, or show only regional buses.</p>
    </section>
    <strong>Map lighting</strong><p>Auto follows sunrise and sunset in San Francisco.</p>`;
  const group = panel.querySelector("section")!;
  const reset = group.querySelector("button")!;
  const disclose = group.querySelector<HTMLButtonElement>("[aria-expanded]")!;
  const master = group.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
  const summary = group.querySelector("small")!;
  const types = group.querySelector<HTMLElement>("#muni-types")!;
  disclose.onclick = () => {
    types.hidden = !types.hidden;
    disclose.setAttribute("aria-expanded", String(!types.hidden));
  };
  master.onclick = () => {
    const show = muniTypes.some(mode => hidden.has(mode));
    for (const mode of muniTypes) {
      if (show) hidden.delete(mode);
      else hidden.add(mode);
    }
    refreshAgencies();
    onChange();
  };
  const switches = new Map<MapFilter, HTMLButtonElement>();
  function addSwitch(id: MapFilter, label: string) {
    const row = document.createElement("button");
    row.type = "button";
    row.setAttribute("role", "switch");
    row.setAttribute("aria-label", label);
    switches.set(id, row);
    row.onclick = () => {
      if (hidden.has(id)) hidden.delete(id);
      else hidden.add(id);
      refreshAgencies();
      onChange();
    };
    return row;
  }
  for (const mode of muniTypes) {
    const row = addSwitch(mode, muniModes[mode]);
    row.textContent = muniModes[mode];
    types.append(row);
  }
  for (const id of Object.keys(agencies) as MapAgency[]) {
    if (id === "muni") continue;
    const row = addSwitch(id, agencies[id]);
    row.setAttribute("aria-describedby", `agency-${id}`);
    row.innerHTML = `${agencyIcon(id)}<span>${agencies[id]}<small id="agency-${id}">${description[id]}</small></span>`;
    group.lastElementChild!.before(row);
  }
  reset.onclick = () => {
    if (!hidden.size) return;
    hidden.clear();
    refreshAgencies();
    onChange();
  };
  const choices = document.createElement("div");
  choices.setAttribute("role", "group");
  choices.setAttribute("aria-label", "Map lighting");
  panel.append(choices);
  function refreshLabel() {
    const active = mode === "auto" ? `Auto (${document.body.hasAttribute("data-night") ? "night" : "day"})` : mode;
    const muted: string[] = [];
    const modes = muniTypes.filter(mode => hidden.has(mode));
    if (modes.length) muted.push(modes.length === muniTypes.length ? "Muni" : `Muni (${modes.map(mode => muniModes[mode]).join(", ")})`);
    for (const id of Object.keys(agencies) as MapAgency[]) {
      if (id !== "muni" && hidden.has(id)) muted.push(agencies[id]);
    }
    const filter = hidden.size ? `, hidden vehicles from ${muted.join(", ")}` : "";
    button.setAttribute("aria-label", `Map settings, lighting ${active}${filter}`);
    button.title = "Map settings" + filter;
  }
  function refreshAgencies() {
    const count = muniTypes.filter(mode => !hidden.has(mode)).length;
    const all = count === muniTypes.length;
    summary.textContent = all ? "All vehicle types" : count ? `${count} of ${muniTypes.length} vehicle types` : "No vehicle types";
    master.setAttribute("aria-checked", all ? "true" : count ? "mixed" : "false");
    for (const [id, row] of switches) row.setAttribute("aria-checked", String(!hidden.has(id)));
    reset.setAttribute("aria-disabled", String(!hidden.size));
    button.toggleAttribute("data-filtered", hidden.size > 0);
    refreshLabel();
  }
  const refresh = () => {
    const night = isNight(mode, Date.now());
    document.body.toggleAttribute("data-night", night);
    setNight(night);
    refreshLabel();
    for (const child of choices.children) child.setAttribute("aria-pressed", String(child.id === `light-${mode}`));
  };
  const open = (show: boolean) => {
    panel.hidden = !show;
    button.setAttribute("aria-expanded", String(show));
    if (show) {
      panel.scrollTop = 0;
      disclose.focus({ preventScroll: true });
    }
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
  refreshAgencies();
  setInterval(() => { if (mode === "auto" && !document.hidden) refresh(); }, 60_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  return wrap;
}
