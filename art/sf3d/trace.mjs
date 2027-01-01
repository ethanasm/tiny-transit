// Screen-space markings stay readable above the opaque ground. These
// deliberately dashed traces do not assert a physical tunnel depth.
import { colors } from "./model.mjs";

export function overlay() {
  const canvas = document.createElement("canvas");
  canvas.id = "trace";
  canvas.setAttribute("aria-hidden", "true");
  document.querySelector("#labels").before(canvas);
  const ctx = canvas.getContext("2d");
  const paths = [];
  function clear() {
    paths.length = 0;
    if (canvas.width !== innerWidth || canvas.height !== innerHeight) {
      canvas.width = innerWidth;
      canvas.height = innerHeight;
    } else ctx.clearRect(0, 0, innerWidth, innerHeight);
  }
  function stem(x, y, dx, dy, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + dx, y + dy);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 2, 0, 2 * Math.PI);
    ctx.fill();
  }
  function path(view, route, scale, active) {
    // Match sf-tracks' F / Metro / BART ordering in screen pixels.
    // The projected local normal turns with the map. Ease offsets out
    // at rider scale and away from the shared Market trunk.
    const bart = route.line === "Yellow" || route.line === "Red";
    const spacing = bart ? 6.5 : route.line === "F" ? -5.5 : 0;
    const fade = Math.max(0, Math.min(1, (7 - view.zoom) / 4));
    const line = new Path2D();
    paths.push(line);
    let prev;
    for (const [x, y, z] of route.points) {
      let [a, b, d] = view.project([x, y, z * scale]);
      if (d > 1 || d < -1) {
        prev = null;
        continue;
      }
      if (spacing && fade && x < 1940) {
        const taper = Math.max(0, Math.min(1, (1940 - x) / 60, (48 - Math.abs(y - 0.985 * x)) / 30));
        const [u, v] = view.project([x + 10, y + 9.85, z * scale]);
        const shift = (spacing * fade * taper) / (Math.hypot(u - a, v - b) || 1);
        [a, b] = [a - (v - b) * shift, b + (u - a) * shift];
      }
      if (!prev) line.moveTo(a, b);
      else line.lineTo(a, b);
      prev = true;
    }
    ctx.lineJoin = "round";
    ctx.setLineDash(route.line === "F" || route.line === "14" ? [] : bart ? [10, 4] : [6, 4]);
    function stroke(color, width) {
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.stroke(line);
    }
    stroke("#fffcf1", active ? 7 : bart ? 5.5 : 4);
    stroke(colors[route.line], active ? 4.5 : bart ? 4 : 2.5);
    if (bart || route.line === "F") stroke("#fffdf6", 1);
  }
  function hit(x, y) {
    ctx.lineWidth = 18;
    ctx.setLineDash([]);
    return paths.some((path) => ctx.isPointInStroke(path, x, y));
  }
  return { clear, stem, path, hit };
}
