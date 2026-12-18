import type { Mode } from "@tms/shared";
import type { View } from "./place";

type BusSprite = "bus" | "gg" | "sm";
export type SpriteName = BusSprite | `${BusSprite}_side` | `${BusSprite}_rear` | "gg_icon" | "sm_icon"
  | "lrv" | "lrv_tail" | "bart_lead" | "bart_mid" | "pcc" | "pcc_rear" | "cable";

/** Sprites are drawn at 20 units per metre across the screen. */
export const UNITS_PER_METRE = 20;

/** Size in sprite units [width, height], from each SVG's viewBox. */
export const SPRITE_SIZE: Record<SpriteName, [number, number]> = {
  lrv: [60, 382],
  lrv_tail: [60, 382],
  bart_lead: [70, 362],
  bart_mid: [70, 313],
  gg: [60, 250],
  gg_rear: [60, 250],
  gg_side: [280, 98],
  gg_icon: [48, 48],
  sm: [60, 222],
  sm_rear: [60, 222],
  sm_side: [250, 92],
  sm_icon: [48, 48],
  bus: [60, 222],
  bus_rear: [60, 222],
  bus_side: [250, 92],
  cable: [59, 170],
  pcc: [59, 253],
  pcc_rear: [59, 253],
};

export type Sprites = Record<SpriteName, HTMLImageElement>;

export function loadSprites(): Promise<Sprites> {
  const names = Object.keys(SPRITE_SIZE) as SpriteName[];
  return Promise.all(
    names.map(
      (n) =>
        new Promise<[SpriteName, HTMLImageElement]>((resolve, reject) => {
          const img = new Image();
          // Regional artwork must not hold up either map's first frame.
          if (n.startsWith("gg") || n.startsWith("sm")) {
            img.fetchPriority = "low";
            img.src = `${import.meta.env.BASE_URL}sprites/${n}.svg`;
            resolve([n, img]);
            return;
          }
          img.onload = () => resolve([n, img]);
          img.onerror = () => reject(new Error(`sprite ${n} did not load`));
          img.src = `${import.meta.env.BASE_URL}sprites/${n}.svg`;
        }),
    ),
  ).then((pairs) => Object.fromEntries(pairs) as Sprites);
}

export interface TrainLook {
  /** Sprite per car, lead car first. */
  cars: SpriteName[];
  /** Sprite units each car overlaps the one ahead of it, along the train. */
  overlap: number;
  /** Rotation in degrees to apply to the sprites so they point along the direction of travel. */
  rotate: number;
  /** Mirror the sprites left to right (side views travelling left). */
  mirror: boolean;
  /** Length of one sprite along the direction of travel is its height, or its width for side sprites. */
  side: boolean;
}

/**
 * Which sprites make up a vehicle seen from the map's camera. Every sprite shows its end face at the
 * bottom, the end nearer the camera: front sprites travel down the screen, tail sprites up it.
 */
export function trainLook(mode: Mode, cars: number, view: View, screenAngle: number, bus: BusSprite = "bus"): TrainLook {
  const n = Math.max(1, Math.round(cars));
  const down = screenAngle > 90 && screenAngle < 270;
  if (mode === "bus" && (view === "side-left" || view === "side-right")) {
    const left = view === "side-left";
    return { cars: [`${bus}_side`], overlap: 0, rotate: screenAngle - (left ? 270 : 90), mirror: left, side: true };
  }
  const rotate = down ? screenAngle - 180 : screenAngle;
  if (mode === "bart") {
    // The car nearest the camera shows a cab face: the lead going down, the last car going up.
    const mids: SpriteName[] = Array(n - 1).fill("bart_mid");
    return { cars: down ? ["bart_lead", ...mids] : [...mids, "bart_lead"], overlap: 3, rotate, mirror: false, side: false };
  }
  if (mode === "metro") return { cars: Array(n).fill(down ? "lrv" : "lrv_tail"), overlap: 41, rotate, mirror: false, side: false };
  // Cable has a single nose-down sprite, so turn the whole car for both directions.
  if (mode === "cablecar") return { cars: ["cable"], overlap: 0, rotate: screenAngle - 180, mirror: false, side: false };
  if (mode === "streetcar") return { cars: Array(n).fill(down ? "pcc" : "pcc_rear"), overlap: 0, rotate, mirror: false, side: false };
  return { cars: Array(n).fill(down ? bus : `${bus}_rear`), overlap: 0, rotate, mirror: false, side: false };
}
