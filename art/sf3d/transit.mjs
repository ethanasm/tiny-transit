// Coordinates throughout are [east, north, up] in corridor metres.
export function prepare(route) {
  let length = 0;
  route.distances = route.points.map(([e, n], i, points) => {
    if (i) length += Math.hypot(e - points[i - 1][0], n - points[i - 1][1]);
    return length;
  });
  route.length = length;
  return route;
}

function sample(route, distance) {
  const { points, distances, length } = route;
  const d = Math.max(0, Math.min(length, distance));
  let i = 1,
    end = distances.length - 1;
  while (i < end) {
    const mid = (i + end) >> 1;
    if (distances[mid] < d) i = mid + 1;
    else end = mid;
  }
  const [x, y, z, level] = points[i - 1],
    [a, b, c] = points[i];
  const t = (d - distances[i - 1]) / (distances[i] - distances[i - 1]);
  return {
    at: [x + t * (a - x), y + t * (b - y), z + t * (c - z)],
    level,
    heading: (360 + (Math.atan2(a - x, b - y) * 180) / Math.PI) % 360,
  };
}

// Keep the center on the track. The rigid F car faces along the chord
// between its two quarter-length points, even at a polyline vertex.
export function position(route, distance) {
  const here = sample(route, distance);
  if (route.line === "F") {
    const d = Math.min(route.length, Math.max(0, distance));
    const [x, y] = sample(route, d - 4.25).at;
    const [a, b] = sample(route, d + 4.25).at;
    here.heading = (360 + (Math.atan2(a - x, b - y) * 180) / Math.PI) % 360;
  }
  return here;
}

function match(route, x, y) {
  let error = Infinity,
    distance;
  for (let i = 1; i < route.points.length; i++) {
    const [a, b] = route.points[i - 1],
      [e, n] = route.points[i];
    const u = e - a,
      v = n - b;
    const t = Math.max(0, Math.min(1, ((x - a) * u + (y - b) * v) / (u * u + v * v)));
    const gap = Math.hypot(x - a - t * u, y - b - t * v);
    if (gap < error) {
      error = gap;
      distance = route.distances[i - 1] + t * Math.hypot(u, v);
    }
  }
  return { error, distance };
}

// Match only reported services and directions. Do not infer a passage or
// extrapolate beyond a fix. Old observations cannot advance the clock.
export function ingest(scene, snapshot, previous = new Map(), now = snapshot.generatedAt) {
  const fleet = new Map();
  const rejected = { outside: 0, unmatched: 0, older: 0, conflicts: 0, stale: 0 };
  const [west, south, east, north] = scene.bounds;
  for (const v of snapshot.vehicles) {
    const x = (v.lon - scene.origin[1]) * scene.scale[0],
      y = (v.lat - scene.origin[0]) * scene.scale[1];
    if (!(x >= west && x <= east && y >= south && y <= north)) {
      rejected.outside++;
      continue;
    }
    const route = scene.routes.find((r) => r.line === v.line && r.direction === v.direction);
    if (!route || !Number.isFinite(v.fixTime)) {
      rejected.unmatched++;
      continue;
    }
    const { error, distance } = match(route, x, y);
    if (error > 25) {
      rejected.unmatched++;
      continue;
    }
    const old = fleet.get(v.id) ?? previous.get(v.id);
    const stale = !!snapshot.stale?.[v.agency] || now - v.fixTime > 90;
    // First valid fix at a timestamp wins, including across responses.
    // A repeated fix cannot clear a stale flag after signal loss.
    if (old && old.time === v.fixTime) {
      if (old.route !== route || Math.abs(old.distance - distance) > 1e-6) rejected.conflicts++;
      fleet.set(v.id, stale && !old.stale ? { ...old, stale: true } : old);
      continue;
    }
    if (old && (old.time > v.fixTime || (old.route === route && old.distance > distance))) {
      rejected.older++;
      fleet.set(v.id, { ...old, stale: old.stale || stale || now - old.time > 90 });
      continue;
    }
    fleet.set(v.id, {
      id: v.id,
      route,
      distance,
      time: v.fixTime,
      error,
      stale,
      source: v.agency === "bart" ? "estimated" : v.source,
    });
  }
  for (const fix of fleet.values()) if (fix.stale) rejected.stale++;
  return { fleet, rejected };
}

export function simulated(routes, dense) {
  const starts = { F: 535, 14: 0, N: 165, Yellow: 610 };
  const fleet = [];
  for (const route of routes) {
    if (!(route.line in starts) || (!dense && route.direction === "inbound")) continue;
    const count = dense ? 6 : 1;
    for (let i = 0; i < count; i++) {
      const start = (starts[route.line] + (i * route.length) / count) % route.length;
      fleet.push({ id: route.id + "-" + i, route, start, distance: start, source: "simulation" });
    }
  }
  return fleet;
}

export function gentle(zoom) {
  const t = Math.min(1, Math.max(0, (Math.log2(zoom) - 1) / 2));
  return 28 * t * t * (3 - 2 * t);
}

// A deterministic overlap at Fourth and Market. Snap the common control
// separately to each service's own directed shape, never across levels.
export function crossing(routes) {
  return ["F", "N", "Yellow", "T"].map((line) => {
    const route = routes.find((r) => r.line === line && r.direction === "outbound");
    const { distance } = match(route, 919, 911);
    return { id: route.id, route, distance, start: distance, source: "simulation" };
  });
}

export function describe(item) {
  if (!item.route) return item.name;
  const level = {
    street: "Surface",
    metro: "Muni Metro",
    central: "Central Subway",
    bart: "BART",
    portal: "Portal",
  }[item.level];
  return (
    [item.route.line, level, item.route.direction].join(" · ") +
    (item.source === "estimated" ? " · estimated" : "")
  );
}
