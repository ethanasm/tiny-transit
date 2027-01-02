// What a display shows, kept on the device alone.
import type { Spot } from "../home/camera";
import { BOARD_VIEW_KEY, isAway } from "../ui/account-key";

export type Source = { is: "stop"; name: string; x: number; y: number } | { is: "commute"; id: string };
export interface Settings { source?: Source; weather: boolean; dim: boolean; spot?: Spot }
const USUAL: Settings = { weather: false, dim: true };
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;

const numbers = (o: Record<string, unknown>, ...keys: string[]) => keys.every((k) => Number.isFinite(o[k]));
export function readSettings(store: Store): Settings {
  let kept: Record<string, unknown>;
  try {
    kept = Object(JSON.parse(store?.getItem(BOARD_VIEW_KEY) ?? "{}")) as Record<string, unknown>;
  } catch {
    return { ...USUAL };
  }
  const source = Object(kept.source) as Record<string, unknown>, spot = Object(kept.spot) as Record<string, unknown>;
  return {
    weather: kept.weather === true, dim: kept.dim !== false,
    ...(source.is === "stop" && typeof source.name === "string" && numbers(source, "x", "y") ? { source: { is: "stop", name: source.name, x: source.x as number, y: source.y as number } } : {}),
    ...(source.is === "commute" && typeof source.id === "string" ? { source: { is: "commute", id: source.id } } : {}),
    ...(numbers(spot, "zoom", "x", "y") ? { spot: { zoom: spot.zoom as number, x: spot.x as number, y: spot.y as number } } : {}),
  };
}

/** Whether it was kept. What is on the page goes on either way. */
export function keepSettings(store: Store, settings: Settings): boolean {
  try {
    if (!store || isAway()) return false;
    store.setItem(BOARD_VIEW_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

/** What kind of screen this is, for the person who confirms it. */
export function kindOf({ userAgent: ua, maxTouchPoints }: Pick<Navigator, "userAgent" | "maxTouchPoints">): "tv" | "tablet" | "computer" | "phone" {
  if (/\bTV\b|SmartTV|SMART-TV|Tizen|Web0S|CrKey|BRAVIA|\bAFT\w|AppleTV|GoogleTV|Roku/i.test(ua)) return "tv";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1) || (/Android/.test(ua) && !/Mobile/.test(ua))) return "tablet";
  return /iPhone|Mobile/.test(ua) ? "phone" : "computer";
}
