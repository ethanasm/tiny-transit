// Screen-space markings stay readable above the opaque ground. These
// deliberately dashed traces do not assert a physical tunnel depth.
import { colors } from "./model.mjs";

export function overlay() {
  const canvas = document.createElement("canvas");
  canvas.id = "trace";
  canvas.setAttribute("aria-hidden", "true");
  document.querySelector("#labels").before(canvas);
  const ctx = canvas.getContext("2d");
  function clear() {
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
    ctx.beginPath();
    let drawing = false;
    for (const [x, y, z, level] of route.points) {
      if (level === "street") {
        drawing = false;
        continue;
      }
      const [a, b, d] = view.project([x, y, z * scale]);
      if (d > 1 || d < -1) {
        drawing = false;
        continue;
      }
      if (drawing) ctx.lineTo(a, b);
      else ctx.moveTo(a, b);
      drawing = true;
    }
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = active ? 6 : 3;
    ctx.strokeStyle = active ? "#fffdf4" : "#ffffff99";
    ctx.stroke();
    ctx.lineWidth = active ? 3 : 1.5;
    ctx.strokeStyle = active ? colors[route.line] : "#4d6077aa";
    ctx.stroke();
  }
  return { clear, stem, path };
}
