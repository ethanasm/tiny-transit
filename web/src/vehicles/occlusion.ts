// Where the map art hides the street behind buildings, from the building-height mask the art
// pipeline writes next to the tiles (map/occlusion.png and occlusion.json; see art/README.md).
import { type MapManifest, project } from "@tms/shared";
import type { Pt, Track } from "../motion/track";
import type { Tracks } from "./place";
import { folder, type MapStyle } from "../map/style";
import type { Placed } from "./layer";

// The T's street stretch begins under I-80. The building mask does not include the
// overpass. Keep the train dim until it clears the Brannan side of the deck on 4th.
const FOURTH_STREET_RAMP = { lat: 37.779976, lon: -122.39863 };

/** Distances along each offset T lane in map pixels. Share the exact same cutoff
 * between the painted rail endpoint and the train's change in shading. */
export class FourthStreetDeck {
  readonly ramp: Pt;
  readonly spans = new Map<Track, { mouth: number; split: number }>();

  constructor(tracks: Tracks, manifest: MapManifest) {
    this.ramp = project(manifest, FOURTH_STREET_RAMP);
    for (const { agency, line, direction, track, stretches } of tracks.all) {
      if (agency !== "muni" || line !== "T") continue;
      const side = direction === "outbound" ? -1 : 1;
      for (const [i, st] of stretches.entries()) {
        if (st.level !== "street" || stretches[i + side]?.level !== "metro") continue;
        const start = track.sAt(st.from);
        const end = track.sAt(st.to);
        const mouth = track.locate(this.ramp, start, end).s;
        this.spans.set(track, { mouth, split: side < 0 ? start : end });
      }
    }
  }

  covers({ track, s }: Placed): boolean {
    const span = track && this.spans.get(track);
    return !!span && s !== undefined && s >= Math.min(span.mouth, span.split) && s <= Math.max(span.mouth, span.split);
  }
}

/** occlusion.json */
export interface OcclusionInfo {
  /** The PNG, relative to the page. */
  path: string;
  /** Map px per mask px, both ways. */
  scale: number;
  /** Map px a point moves up the screen per metre above the ground. */
  kPxPerMetre: number;
}

/** A street vehicle is tested this high above the street, in metres: about half a bus or cable car. */
export const VEHICLE_Z = 1.5;
/** A vehicle moves between shown and behind over this many seconds, so it doesn't flicker at a building's edge. */
export const BEHIND_SEC = 0.3;

/**
 * Building heights over the map, one byte per mask px (metres, 0 = open ground). A point z metres
 * above the ground at map px (x, y) is hidden when the mask at (x, y - z * kPxPerMetre) is higher
 * than z. Outside the mask nothing is hidden.
 */
export class OcclusionMask {
  constructor(
    readonly heights: Uint8Array,
    readonly width: number,
    readonly height: number,
    readonly scale: number,
    readonly kPxPerMetre: number,
  ) {
    if (heights.length !== width * height) throw new Error("mask size does not match its pixels");
  }

  hidden(x: number, y: number, z = VEHICLE_Z): boolean {
    const i = Math.floor(x / this.scale);
    const j = Math.floor((y - z * this.kPxPerMetre) / this.scale);
    if (i < 0 || j < 0 || i >= this.width || j >= this.height) return false;
    return this.heights[j * this.width + i]! > z;
  }
}

/** Fetches and decodes the mask once. Null when the map has none or it can't be read: then no street vehicle is behind anything. */
export async function loadOcclusion(base: string, style: MapStyle = "classic", signal?: AbortSignal): Promise<OcclusionMask | null> {
  try {
    const root = `${base}${folder(style)}/`;
    const info = (await (await fetch(`${root}occlusion.json`, { signal })).json()) as OcclusionInfo;
    if (!(info.scale > 0 && info.kPxPerMetre > 0)) return null;
    const blob = await (await fetch(root + info.path.split("/").pop(), { signal })).blob();
    if (signal?.aborted) return null;
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    const { width, height } = bmp; // a closed bitmap reports 0 x 0
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const rgba = ctx.getImageData(0, 0, width, height).data; // once, at load
    canvas.width = 0; // let the browser free the decode canvas now, not at the next GC
    const heights = new Uint8Array(width * height);
    for (let k = 0; k < heights.length; k++) heights[k] = rgba[k * 4]!;
    return new OcclusionMask(heights, width, height, info.scale, info.kPxPerMetre);
  } catch (e) {
    if (!signal?.aborted) console.warn("no occlusion mask:", e);
    return null;
  }
}

/**
 * How far out of sight each vehicle is drawn, 0 (in the open) to 1 (behind a building or
 * underground), eased over BEHIND_SEC. One mask lookup per street vehicle per frame, at its lead
 * car. Underground trains are always 1: drawn dimmed and outlined in the tunnel band, so a train
 * in the subway doesn't read as on the street. One passing a portal eases between the two looks.
 */
export class Behind {
  /**
   * Per drawn copy: how far behind, when, the step it was last seen in, and its track. Keyed by
   * vehicle id, and id + GHOST for the copy fading off a track it has left. Updated in place: no
   * allocation per frame once a vehicle is known.
   */
  private readonly state = new Map<string, { v: number; t: number; seen: number; track: unknown }>();
  private steps = 0;

  constructor(private readonly opts: { reducedMotion?: boolean; deck?: FourthStreetDeck } = {}) {}

  step(items: Placed[], mask: OcclusionMask | null, now: number): void {
    const n = ++this.steps;
    // The fleet lists every live copy before any ghost, so a track switch is seen on the live copy first.
    for (const p of items) {
      const id = p.vehicle.id;
      const key = p.ghost ? id + GHOST : id;
      const street = p.placement.level === "street";
      const target = !street || this.opts.deck?.covers(p) || (mask && mask.hidden(p.placement.x, p.placement.y)) ? 1 : 0;
      let old = this.state.get(key);
      if (old && !p.ghost && old.track !== p.track) {
        // Onto another track: the copy left behind keeps this easing as it fades out; the live one
        // starts afresh where it is now.
        this.state.set(id + GHOST, { ...old });
        old = undefined;
        this.state.delete(id);
      }
      let v = target;
      if (old && !this.opts.reducedMotion) {
        const dv = Math.max(0, now - old.t) / BEHIND_SEC;
        v = target > old.v ? Math.min(target, old.v + dv) : Math.max(target, old.v - dv);
      }
      if (old) {
        old.v = v;
        old.t = now;
        old.seen = n;
      } else this.state.set(key, { v, t: now, seen: n, track: p.track });
      p.behind = v;
    }
    for (const [k, s] of this.state) if (s.seen !== n) this.state.delete(k);
  }
}

/** Suffix of a ghost's key in Behind's state. */
const GHOST = "#ghost";
