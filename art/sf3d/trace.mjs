import { colors } from "./model.mjs";

// Like position(), a segment uses its starting point's level. The N
// changes style at the same vertices in either direction of travel.
export function dashFor(level) {
  if (level === "street") return [];
  if (level === "portal") return [2, 4];
  return level === "bart" ? [10, 4] : [6, 4];
}

function surface(id) {
  const canvas = document.createElement("canvas");
  canvas.id = id;
  canvas.setAttribute("aria-hidden", "true");
  document.querySelector("#labels").before(canvas);
  return canvas.getContext("2d");
}

function reset(ctx) {
  const { canvas } = ctx;
  if (canvas.width !== innerWidth || canvas.height !== innerHeight) {
    canvas.width = innerWidth;
    canvas.height = innerHeight;
  } else ctx.clearRect(0, 0, innerWidth, innerHeight);
}

export function overlay() {
  const ctx = surface("trace");
  const paths = [];
  let stems,
    used = false;
  function clear() {
    paths.length = 0;
    reset(ctx);
  }
  function clearStems() {
    if (used) reset(stems);
    used = false;
  }
  function stem(x, y, dx, dy, color) {
    if (!stems) {
      stems = surface("stems");
      reset(stems);
    }
    if (stems.canvas.width !== innerWidth || stems.canvas.height !== innerHeight) reset(stems);
    used = true;
    stems.strokeStyle = color;
    stems.lineWidth = 1.5;
    stems.beginPath();
    stems.moveTo(x, y);
    stems.lineTo(x + dx, y + dy);
    stems.stroke();
    stems.fillStyle = color;
    stems.beginPath();
    stems.arc(x, y, 2, 0, 2 * Math.PI);
    stems.fill();
  }
  function path(view, route, scale, active) {
    // Keep the original CSS pixel spacing, stroke widths and hit regions.
    const bart = route.line === "Yellow" || route.line === "Red";
    const spacing = bart ? 6.5 : route.line === "F" ? -5.5 : 0;
    const fade = Math.max(0, Math.min(1, (7 - view.zoom) / 4));
    let line,
      level,
      length = 0;
    function flush() {
      if (!line) return;
      ctx.lineJoin = "round";
      ctx.setLineDash(dashFor(level));
      function stroke(color, width) {
        ctx.lineWidth = width;
        ctx.strokeStyle = color;
        ctx.stroke(line);
      }
      stroke("#fffcf1", active ? 7 : bart ? 5.5 : 4);
      stroke(colors[route.line], active ? 4.5 : bart ? 4 : 2.5);
      if (bart || route.line === "F") stroke("#fffdf6", 1);
      line = null;
    }

    let prev;
    for (const [x, y, z, nextLevel] of route.points) {
      let [a, b, d] = view.project([x, y, z * scale]);
      if (d > 1 || d < -1) {
        flush();
        prev = null;
        length = 0;
        continue;
      }
      if (spacing && fade && x < 1940) {
        const taper = Math.max(0, Math.min(1, (1940 - x) / 60, (48 - Math.abs(y - 0.985 * x)) / 30));
        if (taper) {
          const [u, v] = view.project([x + 10, y + 9.85, z * scale]);
          const shift = (spacing * fade * taper) / (Math.hypot(u - a, v - b) || 1);
          [a, b] = [a - (v - b) * shift, b + (u - a) * shift];
        }
      }
      // Discard only segments wholly beyond the same edge. Advance the
      // dash phase through skipped portions so panning doesn't move dashes.
      const outside =
        (a < -18 ? 1 : a > innerWidth + 18 ? 2 : 0) | (b < -18 ? 4 : b > innerHeight + 18 ? 8 : 0);
      if (prev) {
        if (prev.level !== level) {
          flush();
          level = prev.level;
          length = 0;
        }
        if (outside & prev.outside) flush();
        else {
          if (!line) {
            line = new Path2D();
            paths.push(line);
            ctx.lineDashOffset = length;
            line.moveTo(prev.a, prev.b);
          }
          line.lineTo(a, b);
        }
        if (level !== "street") length += Math.hypot(a - prev.a, b - prev.b);
      }
      prev = { a, b, level: nextLevel, outside };
    }
    flush();
  }
  function hit(x, y) {
    ctx.lineWidth = 18;
    ctx.setLineDash([]);
    return paths.some((path) => ctx.isPointInStroke(path, x, y));
  }
  // The route overlay can cover a small rigid car. Repeat its roof on
  // the same display plane with the actual projected chord and heading.
  function streetcar(view, car) {
    const angle = (car.heading * Math.PI) / 180;
    const [e, n, h] = car.at;
    const end = (d) => view.projectGround([e + Math.sin(angle) * d, n + Math.cos(angle) * d, h + 4.4]);
    const a = end(-7),
      b = end(7);
    if (!stems) {
      stems = surface("stems");
      reset(stems);
    }
    used = true;
    stems.save();
    stems.lineCap = "round";
    stems.beginPath();
    stems.moveTo(a[0], a[1]);
    stems.lineTo(b[0], b[1]);
    for (const [color, width] of [
      ["#183932", 7],
      ["#fff2d5", 5],
      ["#b44121", 2.5],
    ]) {
      stems.strokeStyle = color;
      stems.lineWidth = width;
      stems.stroke();
    }
    stems.restore();
  }
  return { clear, clearStems, stem, path, hit, streetcar };
}
