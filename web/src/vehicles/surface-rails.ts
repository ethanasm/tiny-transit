// Render surface rail on the actual vehicle lanes, not on the shapes' street centrelines.
// The portal at the water is a cutaway of the Tube: BART stays underground throughout.
import { type MapManifest, isTransbayTube, project } from "@tms/shared";
import { type Drawn, drawnDepth } from "../map/extent";
import type { MapView } from "../map/view";
import { type Pt, Track } from "../motion/track";
import { BART_STRETCH, bandBodies } from "./band";
import { FourthStreetDeck, type OcclusionMask } from "./occlusion";
import type { Tracks } from "./place";

const railColors = { J: "#ee9429", N: "#12659c", T: "#bf2b45" };
type RailLine = keyof typeof railColors;

interface Portal {
  at: Pt;
  /** Direction from underground to the exposed track, clockwise from down. */
  angle: number;
  tube: boolean;
}

export function surfaceGeometry(tracks: Tracks, m: MapManifest, drawn: Drawn, mask: OcclusionMask, deck: FourthStreetDeck) {
  const portals: Portal[] = [];
  const lanes: { line: RailLine; runs: Pt[][]; front: boolean }[] = [];
  const visible = (p: Pt) => drawnDepth(drawn, p) >= 0 && !mask.hidden(p.x, p.y, 0);
  // Include the full widest stroke (11 × 1.6) and half a sampling step between points.
  function clear(p: Pt, radius: number) {
    const k = mask.scale;
    for (let y = Math.floor((p.y - radius) / k); y <= (p.y + radius) / k; y++) {
      for (let x = Math.floor((p.x - radius) / k); x <= (p.x + radius) / k; x++) {
        if (mask.hidden(x * k, y * k, 0)) return false;
      }
    }
    return true;
  }
  function portal(at: Pt, towards: Pt, tube: boolean) {
    if (!visible(at) || portals.some((p) => Math.hypot(at.x - p.at.x, at.y - p.at.y) < 6 * m.pxPerMetre)) return;
    portals.push({ at, angle: Math.atan2(at.x - towards.x, towards.y - at.y), tube });
  }

  const tube = tracks.staticData.shapes.find((s) => s.direction === "outbound" && isTransbayTube(s));
  if (tube) {
    const body = bandBodies([tube], m)[0];
    if (body) {
      const centre = new Track(body.pts);
      const { s } = centre.locate(project(m, BART_STRETCH.shore));
      // Move bayward until even the rim at overview zoom clears the pier.
      for (let d = 24; d <= 160; d += mask.scale) {
        const at = centre.pointAt(s - d);
        if (clear(at, 52)) {
          portal(at, centre.pointAt(s - d - 50), true);
          break;
        }
      }
    }
  }

  for (const { agency, line, direction, stretches, track } of tracks.all) {
    if (agency !== "muni" || (line !== "J" && line !== "N" && line !== "T")) continue;
    const runs: Pt[][] = [];
    for (const [i, stretch] of stretches.entries()) {
      if (stretch.level !== "street") continue;
      // The transition blends between offset lanes. End the painted rails at the tunnel mouth
      // rather than at the nominal split in ground metres, which may leave a small gap.
      function end(s: number, side: -1 | 1) {
        const other = stretches[i + side];
        if (other?.level !== "metro") return s;
        // The Central Subway split lies beneath the freeway. End the visible rails at
        // the first open section of 4th Street, not across the traffic on the deck.
        const span = deck.spans.get(track);
        if (span?.split === s) {
          const { ramp } = deck;
          const { mouth } = span;
          // The rim sits mostly behind the opening, extending at most 20 px ahead.
          if (direction === "outbound" && clear({ x: ramp.x + 30, y: ramp.y }, 50)) portal(ramp, track.pointAt(mouth - side * 150), false);
          return mouth;
        }
        const body = bandBodies([other.shape], m)[0]!;
        const at = body.pts.at(side === -1 ? -1 : 0)!;
        if (direction === "outbound") portal(at, track.pointAt(s - side * 150), false);
        return track.locate(at, Math.max(0, s - 120), Math.min(track.length, s + 120)).s;
      }
      const from = end(track.sAt(stretch.from), -1);
      const to = end(track.sAt(stretch.to), 1);
      let run: Pt[] | null = null;
      // Sample once at mask resolution. Never join visible pieces across a rooftop.
      const steps = Math.ceil((to - from) / mask.scale);
      if (steps <= 0) continue;
      for (let j = 0; j <= steps; j++) {
        const p = track.pointAt(from + (to - from) * (j / steps));
        // The 4th Street median is drawn one mask cell above the vehicle paths. Keep
        // both rail strokes clear of the building on the approach to the freeway.
        if (line === "T") p.y -= mask.scale;
        if (visible(p) && clear(p, 9 + mask.scale / 2)) {
          if (!run) runs.push((run = []));
          run.push(p);
        } else run = null;
      }
    }
    // Where the J and N coincide at Duboce, show one colour on each of the two tracks.
    lanes.push({ line, runs, front: (line === "J" && direction === "outbound") || (line === "N" && direction === "inbound") });
  }
  return { portals, lanes: lanes.sort((a, b) => Number(a.front) - Number(b.front)) };
}

export class SurfaceRails {
  readonly deck: FourthStreetDeck;
  private layer?: { mask: OcclusionMask; portals: Portal[]; tracks: Path2D; inlays: { line: RailLine; path: Path2D }[] };

  constructor(
    private readonly tracks: Tracks,
    private readonly manifest: MapManifest,
    private readonly drawn: Drawn,
  ) {
    this.deck = new FourthStreetDeck(tracks, manifest);
  }

  draw(ctx: CanvasRenderingContext2D, view: MapView, mask: OcclusionMask | null) {
    if (!mask) return;
    // Portals and visible runs are clipped to the current style's buildings.
    if (this.layer?.mask !== mask) {
      const { portals, lanes } = surfaceGeometry(this.tracks, this.manifest, this.drawn, mask, this.deck);
      const both = new Path2D();
      const inlays = lanes.map(({ line, runs }) => {
        const path = new Path2D();
        for (const run of runs) {
          if (run.length < 2) continue;
          path.moveTo(run[0]!.x, run[0]!.y);
          for (let i = 1; i < run.length; i++) {
            // Omit collinear mask samples from the path stroked each frame.
            const a = run[i - 1]!;
            const p = run[i]!;
            const b = run[i + 1];
            if (b && Math.abs((b.x - p.x) * (p.y - a.y) - (b.y - p.y) * (p.x - a.x)) < 1e-6) continue;
            path.lineTo(p.x, p.y);
          }
        }
        both.addPath(path);
        return { line, path };
      });
      this.layer = { mask, portals, tracks: both, inlays };
    }
    const { ox, oy, scale } = view.camera;
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);
    ctx.lineJoin = "round";
    const unit = Math.max(1, Math.min(1.6, 0.32 / scale));
    ctx.lineWidth = 11 * unit;
    ctx.strokeStyle = "#38455b";
    ctx.stroke(this.layer.tracks);
    ctx.lineWidth = 8 * unit;
    ctx.strokeStyle = "#ebede8";
    ctx.stroke(this.layer.tracks);
    ctx.lineWidth = 5 * unit;
    for (const { line, path } of this.layer.inlays) {
      ctx.strokeStyle = railColors[line];
      ctx.stroke(path);
    }
    for (const p of this.layer.portals) drawPortal(ctx, p, unit);
    ctx.restore();
  }
}

function drawPortal(ctx: CanvasRenderingContext2D, { at, angle, tube }: Portal, unit: number) {
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.rotate(angle);
  if (tube) {
    // Short sleeves on the water side make the submerged pair read as one enclosed tube.
    for (const y of [39, 77, 115, 153]) {
      ctx.fillStyle = "#233e56aa";
      ctx.fillRect(-20, y, 40, 5);
      ctx.fillStyle = "#bceaf4aa";
      ctx.fillRect(-20, y, 40, 2);
    }
  }
  ctx.scale(unit, unit);
  // A cutaway arch across both lanes, with a recess and light catching its raised rim.
  ctx.beginPath();
  ctx.moveTo(-23, 10);
  ctx.bezierCurveTo(-23, -26, 23, -26, 23, 10);
  ctx.strokeStyle = "#222f43";
  ctx.fillStyle = "#111b2c";
  ctx.lineWidth = 11;
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = tube ? "#73afc6" : "#a9b3c2";
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.translate(0, -2);
  ctx.strokeStyle = "#f4fafc";
  ctx.lineWidth = 2;
  ctx.stroke();
  for (const x of [-23, 23]) {
    ctx.beginPath();
    ctx.arc(x, 8, 3.5, 0, 2 * Math.PI);
    ctx.fillStyle = "#ffe28c";
    ctx.fill();
    ctx.strokeStyle = "#222f43";
    ctx.stroke();
  }
  ctx.restore();
}
