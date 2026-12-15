import { project, type MapManifest } from "@tms/shared";
import streets from "../../../shared/data/market-streets.json";
import type { Camera, Pt } from "./view";

export function marketStreets(m: MapManifest) {
  return streets.map((street) => {
    const at = project(m, street);
    const end = project(m, street.end);
    // Taylor and Golden Gate share a corner. Follow the second arm uphill.
    const offsetY = street.name === "Golden Gate Ave" ? Math.sign(end.y - at.y) * 28 : 0;
    return { name: street.name, at, offsetY, side: Math.sign(end.x - at.x), minScale: street.minScale };
  });
}

export interface SignBox extends Pt {
  halfWidth: number;
  halfHeight: number;
}

export function overlapsSign(box: SignBox, used: SignBox[]) {
  return used.some((b) => Math.abs(b.x - box.x) < b.halfWidth + box.halfWidth + 5 && Math.abs(b.y - box.y) < b.halfHeight + box.halfHeight + 4);
}

export function drawMarketStreets(
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  m: MapManifest,
  streets: ReturnType<typeof marketStreets>,
  used: SignBox[],
) {
  if (cam.scale <= 0.4) return;
  ctx.save();
  const compact = cam.width < 500;
  ctx.font = `600 ${compact ? 11 : 12}px -apple-system, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const { name, at, side, minScale, offsetY } of streets) {
    if (cam.scale <= minScale) continue;
    const point = cam.toScreen(at);
    if (point.y < 12 || point.y > cam.height - 12 || point.x < -360 || point.x > cam.width + 360) continue;
    const halfWidth = Math.ceil(ctx.measureText(name).width / 2) + (compact ? 7 : 9);
    const edge = Math.max(54, 17 * m.pxPerMetre * cam.scale);
    const x = Math.round(point.x + side * (edge + halfWidth));
    const y = Math.round(point.y + offsetY);
    if (y < 12 || y > cam.height - 12) continue;
    if (x < halfWidth + 6 || x + halfWidth > cam.width - 6) continue;
    const box = { x, y, halfWidth, halfHeight: 11 };
    if (overlapsSign(box, used)) continue;
    used.push(box);
    ctx.globalAlpha = Math.min(1, (cam.scale - minScale) / 0.1);
    ctx.save();
    ctx.shadowColor = "rgba(10,20,32,.25)";
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1;
    ctx.beginPath();
    ctx.roundRect(x - halfWidth, y - 11, halfWidth * 2, 22, 6);
    ctx.fillStyle = "rgba(23,38,53,.89)";
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = "rgba(255,255,255,.56)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.fillText(name, x, y + 0.5);
  }
  ctx.restore();
}
