import type { MapArt, MapStyle } from "../map/style";

export interface StyleOptions {
  classic: MapArt;
  lidar: Promise<MapArt | null>;
  restoring(value: boolean): void;
  switchTo(art: MapArt, signal: AbortSignal): Promise<void>;
}

const key = "mapStyle";
const titles = { classic: "Classic", lidar: "LiDAR" };

export function styleControl(panel: HTMLElement, toggle: HTMLButtonElement, options: StyleOptions): void {
  panel.insertAdjacentHTML("afterbegin", `
    <strong>Map style</strong>
    <div class="style-choices" role="group" aria-label="Map style">
      <button id="style-classic" aria-pressed="true">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 6l7-3 6 3 7-3v15l-7 3-6-3-7 3zM9 3v15M15 6v15"/></svg>Classic
      </button>
      <button id="style-lidar" aria-pressed="false" disabled>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 21V9h8v12m0-18h9v18H2m9-18v6M6 13h1m-1 4h1m8-10h1m-1 5h1m-1 5h1"/></svg>LiDAR
      </button>
    </div>
    <p role="status"></p>`);
  const classic = panel.querySelector<HTMLButtonElement>("#style-classic")!;
  const lidar = panel.querySelector<HTMLButtonElement>("#style-lidar")!;
  const status = panel.querySelector<HTMLElement>('[role="status"]')!;
  let active: MapStyle = "classic";
  let pending: AbortController | undefined;
  let restore = false;
  try { restore = localStorage.getItem(key) === "lidar"; } catch { /* Storage is optional. */ }
  options.restoring(restore);

  const refresh = () => {
    classic.setAttribute("aria-pressed", String(active === "classic"));
    lidar.setAttribute("aria-pressed", String(active === "lidar"));
    toggle.setAttribute("aria-description", `Map style, ${titles[active]}`);
  };
  const choose = async (art: MapArt) => {
    restore = false;
    if (pending && art.style !== active) return; // Already loading this choice.
    pending?.abort();
    const attempt = pending = new AbortController();
    const done = (message: string) => {
      if (pending !== attempt) return;
      pending = undefined;
      options.restoring(false);
      status.textContent = message;
      refresh();
    };
    const failed = () => {
      attempt.abort();
      done(`${titles[art.style]} couldn’t load. Still using ${titles[active]}.`);
    };
    const timer = setTimeout(failed, 10_000);
    try {
      if (art.style !== active) {
        status.textContent = `Loading ${titles[art.style]}…`;
        await options.switchTo(art, attempt.signal);
        if (attempt.signal.aborted) return;
        active = art.style;
      }
      try { localStorage.setItem(key, active); } catch { /* Session only. */ }
      done("");
    } catch {
      failed();
    } finally {
      clearTimeout(timer);
    }
  };

  refresh();
  classic.onclick = () => void choose(options.classic);
  void options.lidar.then((art) => {
    if (!art) {
      options.restoring(false);
      status.textContent = "LiDAR is unavailable for this map.";
      return;
    }
    lidar.disabled = false;
    lidar.onclick = () => void choose(art);
    if (restore) void choose(art);
  });
}
