import * as T from "../node_modules/three/build/three.module.min.js";
import { prepare, match, position } from "../transit.mjs";

// Cross-section in metres in the local tangent frame. The crown is open.
// The pilot supplies schematic rail levels, not surveyed engineering sections.
const onLevel = (tag, layer) => tag === layer || (layer === "metro" && tag === "portal");
function bore(route, level) {
  const mesh = [],
    rgb = [],
    idx = [];
  const edge = level === "bart" ? 0x60c7e4 : level === "central" ? 0xff7774 : 0x76b7fb;
  const profile = [
    [-6, 3.8, 0x344654],
    [-5.5, 4, 0xece9d4],
    [-4.8, 4, edge],
    [-4.4, 3.9, 0x91a4ac],
    [-4.35, 2.1, 0x566977],
    [-3.95, 0.75, 0x364550],
    [-3, -0.24, 0x23303c],
    [-1, -0.24, 0x566777],
    [-0.89, 0.02, 0xbecbd1],
    [-0.62, 0.02, 0x354654],
    [-0.56, -0.24, 0x23303c],
    [0.56, -0.24, 0x354654],
    [0.62, 0.02, 0xbecbd1],
    [0.89, 0.02, 0x566777],
    [1, -0.24, 0x23303c],
    [3, -0.24, 0x364550],
    [3.95, 0.75, 0x566977],
    [4.35, 2.1, 0x91a4ac],
    [4.4, 3.9, edge],
    [4.8, 4, 0xece9d4],
    [5.5, 4, 0x344654],
    [6, 3.8],
  ];
  const pts = route.points;
  function side(i, w, h) {
    const [x, y, z] = pts[i],
      a = pts[Math.max(i - 1, 0)],
      b = pts[Math.min(i + 1, pts.length - 1)];
    const dx = b[0] - a[0],
      dy = b[1] - a[1],
      l = Math.hypot(dx, dy) || 1;
    return [x - (w * dy) / l, y + (w * dx) / l, z + h];
  }
  for (let j = 1; j < profile.length; j++) {
    const [w, h, c] = profile[j - 1],
      [ww, hh] = profile[j],
      color = new T.Color(c);
    let previous = false;
    for (let i = 0; i < pts.length; i++) {
      const current = onLevel(pts[i][3], level);
      if (current || previous) {
        const k = mesh.length / 3;
        mesh.push(...side(i, w, h), ...side(i, ww, hh));
        rgb.push(...color.toArray(), ...color.toArray());
        if (previous) idx.push(k - 2, k - 1, k, k, k - 1, k + 1);
      }
      previous = current;
    }
  }
  // Repeated ties, service lights and lining joints in the same draw as the shell.
  function panel(start, end, w1, w2, h1, h2, c) {
    const color = new T.Color(c),
      k = mesh.length / 3;
    for (const [pt, w, h] of [
      [start, w1, h1],
      [start, w2, h2],
      [end, w1, h1],
      [end, w2, h2],
    ]) {
      const [x, y, z] = pt.at,
        angle = (pt.heading * Math.PI) / 180;
      mesh.push(x - w * Math.cos(angle), y + w * Math.sin(angle), z + h);
      rgb.push(...color.toArray());
    }
    idx.push(k, k + 1, k + 2, k + 2, k + 1, k + 3);
  }
  for (let i = 1; i < route.length - 2; i += 1.5) {
    const a = position(route, i);
    if (!onLevel(a.level, level)) continue;
    panel(a, position(route, i + 0.32), -1.52, 1.52, -0.18, -0.18, 0x53616c);
    if (i % 9 !== 1) continue;
    const b = position(route, i + 0.36),
      d = position(route, i + 1.9);
    for (const sign of [-1, 1]) {
      panel(a, b, sign * 2.9, sign * 3.88, -0.18, 0.84, 0x4e6071);
      panel(a, b, sign * 3.88, sign * 4.29, 0.84, 2.25, 0x687f8a);
      panel(a, b, sign * 4.29, sign * 4.32, 2.25, 3.86, 0xbac5c8);
      panel(a, d, sign * 4.18, sign * 4.18, 2.35, 2.72, 0xffedbc);
    }
  }
  for (let index = 0; index < pts.length; index++) {
    if (!onLevel(pts[index][3], level)) continue;
    const cap =
      index === 0 ||
      index === pts.length - 1 ||
      (pts[index][3] === "portal" && (pts[index - 1][3] === "street" || pts[index + 1][3] === "street"));
    if (!cap) continue;
    const end = position(route, route.distances[index]);
    const inner = position(route, route.distances[index] + (index === 0 ? 1.3 : -1.3));
    for (const sign of [-1, 1]) {
      panel(inner, end, sign * 3.8, sign * 5.45, 0.2, 4.45, 0xc5bd9e);
      panel(inner, end, sign * 5.45, sign * 6.15, 4.45, 4.45, edge);
    }
  }
  const shape = new T.BufferGeometry();
  shape.setAttribute("position", new T.Float32BufferAttribute(mesh, 3));
  shape.setAttribute("color", new T.Float32BufferAttribute(rgb, 3));
  shape.setIndex(idx);
  return new T.Mesh(shape, new T.MeshBasicMaterial({ vertexColors: true, side: T.DoubleSide }));
}

// One representative car per recorded observation, no invented consist.
// Combine all colored panels into one instanced draw per visible train.
function car(v, metrics) {
  const unit = new T.BoxGeometry(),
    bits = [],
    bart = v.level === "bart",
    spec = metrics[bart ? "BART" : "N"],
    length = spec.length;
  const accent = bart ? 0x269add : 0xc64035;
  function piece(x, y, z, w, d, h, c) {
    bits.push([x, y, z, w, d, h, c]);
  }
  piece(0, 0, 0.69, 2.65, length - 0.9, 0.82, 0x293843);
  piece(0, 0, 2.05, 3, length, 2.4, 0xe7e8dd);
  piece(0, 0, 3.24, 2.75, length - 0.22, 0.24, 0xb9c6c7);
  for (const s of [-1, 1]) {
    piece(0, (s * length) / 2, 2.49, 2.65, 0.14, 1.07, 0x193241);
    piece(0, (s * length) / 2, 1.78, 2.94, 0.12, 0.34, accent);
    piece(0, s * (length / 2 - 1.7), 3.39, 2.44, 2.12, 0.22, accent);
    piece(0, s * 3, 3.53, 1.89, 3.5, 0.42, 0x8a999b);
    for (let i = 0; i < 10; i++)
      piece(1.504 * s, ((i - 4.5) * (length - 1)) / 10, 2.37, 0.06, (length - 1) / 10 - 0.16, 1.09, 0x214357);
    piece(1.51 * s, 0, 1.54, 0.07, length, 0.39, accent);
    for (const t of [-1, 1]) {
      piece(1.54 * s, t * length * 0.29, 1.94, 0.06, 1.23, 2.06, 0x768c97);
      piece(1.58 * s, t * length * 0.29, 2.35, 0.06, 0.85, 0.95, 0x1b3346);
      piece(s, (t * length) / 2, 1.36, 0.42, 0.21, 0.25, t === 1 ? 0xffefbd : 0xef5343);
    }
  }
  const body = new T.InstancedMesh(unit, new T.MeshBasicMaterial(), bits.length);
  bits.forEach(([x, y, z, w, d, h, c], i) => {
    body.setMatrixAt(
      i,
      new T.Matrix4().makeScale((w * spec.width) / 3, d, h).setPosition((x * spec.width) / 3, y, z),
    );
    body.setColorAt(i, new T.Color(c));
  });
  return body;
}

// Restrict both mesh work and the second pass to one local window. Keep
// the source vertices, including exactly straight runs. Cap the open ends.
export function windowFor(route, point, level) {
  const center = match(route, ...point);
  if (center.error > 230) return null;
  const bin = Math.round(center.distance / 64);
  const indices = route.distances.flatMap((d, i) => (Math.abs(d - bin * 64) <= 192 ? [i] : []));
  if (indices.length < 2) return null;
  const start = indices[0],
    end = indices.at(-1);
  const points = route.points.slice(start, end + 1);
  if (!points.some((p) => onLevel(p[3], level))) return null;
  return {
    key: route.id + "/" + level + "/" + bin,
    route: prepare({ points, line: route.line }),
    start: route.distances[start],
    end: route.distances[end],
  };
}
const names = { metro: "Muni Metro", bart: "BART", central: "Central Subway" };
export function section(view, renderer, stations, trip, data, metrics, refresh) {
  const $ = (id) => document.getElementById(id);
  const root = new T.Scene(),
    cars = new Map();
  const layerFor = (v) =>
    v?.route
      ? v.level === "portal"
        ? "metro"
        : names[v.level] && v.level
      : v?.name === "Union Square"
        ? "central"
        : "metro";
  const find = (v) => stations.find((s) => s.names.includes(v?.name));
  let active,
    track,
    windows = 0;
  let site,
    layer,
    entry,
    owner,
    visible,
    wasOpen = false;
  const symbols = {
    Elevator: "M4 8h16v13H4z M8 6V1m-3 3 3-3 3 3m5-3v5m-3-3 3 3 3-3 M12 11v7",
    Stairs: "M2 20h5v-5h5v-5h5V5h5",
    Entrance: "M4 21V4h16v17 M12 20V9m-4 4 4-4 4 4",
    "Escalator and stairs": "M3 20h5l10-11h3a2 2 0 0 0 0-4h-5L6 16H3a2 2 0 0 0 0 4Z M9 12V8 M9 5h.2",
  };
  const overlay = document.createElement("canvas");
  overlay.style.pointerEvents = "none";
  overlay.setAttribute("aria-hidden", "true");
  $("labels").before(overlay);
  const ctx = overlay.getContext("2d");
  for (const s of stations) {
    for (const e of s.doors) {
      const b = document.createElement("button");
      b.className = "pin entrance";
      b.hidden = true;
      b.dataset.type = e.kind;
      b.title = [s.names.length > 1 && e.at[1] > 1000 ? "Union Square" : s.names[0], e.ref, e.kind]
        .filter(Boolean)
        .join(" · ");
      b.setAttribute("aria-label", b.title);
      b.innerHTML =
        '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="' +
        symbols[e.kind] +
        '"/></svg>' +
        e.ref;
      b.onclick = () => {
        entry = e;
        refresh();
      };
      $("labels").append(b);
      e.button = b;
    }
  }
  for (const id of Object.keys(names)) {
    $(id).onclick = () => {
      layer = id;
      entry = null;
      // Powell and Union Square share a footprint, not a rail alignment.
      if (site) {
        const focus = site.names.length > 1 ? (id === "central" ? "Union Square" : "Powell") : site.names[0];
        const stop = data.stops.find((s) => s.name === focus);
        if (stop) {
          view.center.set(stop.at[0], stop.at[1] - (innerWidth < 760 ? 32 : 0), 0);
          view.zoom = innerWidth < 760 ? 7 : 8;
          view.update();
        }
      }
      refresh();
    };
  }
  function select(v) {
    if (owner === v && (!v?.route || layer === layerFor(v))) return;
    owner = v;
    site = find(v);
    entry = null;
    layer = site || v?.route ? layerFor(v) : null;
    const list = $("entrances");
    list.replaceChildren(new Option("Station access", ""));
    $("doorList").replaceChildren();
    if (site) {
      $("connection").textContent =
        (site.names.length > 1
          ? "Powell and Union Square share a passage. The T crosses Market on its own alignment. "
          : "Muni Metro runs above BART. ") +
        "Entrance types from 511 station diagram " +
        site.source.split("/").at(-2) +
        ".";
    }
    site?.doors.forEach((e, i) => {
      const item = document.createElement("p");
      item.textContent = e.button.title + (e.landing ? " · landing mapped" : " · landing unknown");
      $("doorList").append(item);
      const name =
        e.kind === "Elevator" && site.names.length > 1 ? (e.at[1] > 1000 ? "Union Square" : "Powell") : "";
      list.add(new Option([e.ref, name, e.kind].filter(Boolean).join(" · "), i));
    });
    list.onchange = () => {
      entry = list.value === "" ? null : site.doors[+list.value];
      const [x, y] = entry?.at || owner.at;
      view.center.set(x, y, entry?.at[2] ?? owner.at[2]);
      view.zoom = entry ? Math.max(16, view.zoom) : 9;
      view.update();
      refresh();
    };
  }
  // Verified, unexpired outages are provided separately by the same-origin host.
  let outages = [];
  function getOutage(door) {
    return outages.find(
      (o) =>
        o.node === door?.node &&
        o.verified === true &&
        ["BART", "SFMTA"].includes(o.agency) &&
        o.status === "out" &&
        Number.isFinite(o.asOf) &&
        Number.isFinite(o.expires) &&
        o.asOf <= Date.now() &&
        Date.now() < o.expires,
    );
  }
  let lastKey;
  function prepareView(v) {
    select(v);
    const key = [view.revision, layer, entry?.node, owner?.id, v?.held].join("/");
    if (key === lastKey && !outages.length) return;
    lastKey = key;
    visible = !!layer && view.zoom >= 5;
    $("levels").hidden = !visible || !site;
    $("accessInfo").hidden = !site || !visible;
    $("readout").hidden = !visible;
    $("entrances").hidden = !site || !visible;
    const current = entry ? String(site.doors.indexOf(entry)) : "";
    if (site && $("entrances").value !== current) $("entrances").value = current;
    const outage = visible && entry && getOutage(entry);
    $("outage").hidden = !outage;
    if (outage)
      $("outage").textContent =
        outage.agency + " · Outage reported " + new Date(outage.asOf).toLocaleTimeString();
    if (visible) {
      for (const id of Object.keys(names)) {
        $(id).hidden = id === "central" && !site?.names.includes("Union Square");
        $(id).setAttribute("aria-pressed", String(id === layer));
      }
      const note = entry
        ? [entry.ref, entry.kind, outage ? "See outage" : "Status unknown"].filter(Boolean).join(" · ")
        : names[layer] + " · Schematic depth" + (v.held ? " · Last position" : "");
      if ($("readout").textContent !== note) $("readout").textContent = note;
    }
    const line = { bart: "Yellow", metro: "N", central: "T" }[layer];
    const route =
      v?.route && !v.fixed ? v.route : data.routes.find((r) => r.line === line && r.direction === "outbound");
    const next =
      visible && !view.motion.matches && route
        ? windowFor(route, [view.center.x, view.center.y], layer)
        : null;
    if (next?.key !== active?.key) {
      if (track) {
        root.remove(track);
        track.geometry.dispose();
        track.material.dispose();
        track = null;
      }
      active = next;
      if (active) {
        track = bore(active.route, layer);
        root.add(track);
        windows++;
      }
    }
  }
  function render(v) {
    if (!track) return;
    for (const car of cars.values()) car.visible = false;
    for (const item of trip.items) {
      if (!onLevel(item.level, layer) || item.future || (item.held && v !== item)) continue;
      const snap = match(active.route, ...item.at);
      if (snap.error > 0.5) continue;
      if (!cars.has(item)) {
        const mesh = car(item, metrics);
        cars.set(item, mesh);
        root.add(mesh);
      }
      const mesh = cars.get(item);
      const a = position(item.route, item.distance - 6).at,
        b = position(item.route, item.distance + 6).at;
      mesh.visible = true;
      mesh.position.set(...item.at.slice(0, 3));
      mesh.rotation.z = -Math.atan2(b[0] - a[0], b[1] - a[1]);
    }
    root.scale.z = view.heightScale;
    renderer.autoClear = false;
    try {
      renderer.clearDepth();
      renderer.render(root, view.camera);
    } finally {
      renderer.autoClear = true;
    }
  }
  let previousKey, lastOccupied;
  $("accessInfo").ontoggle = () => {
    previousKey = null;
    refresh();
  };
  function annotate() {
    const key = [view.revision, owner?.id, entry?.node, visible, layer].join("/");
    if (previousKey === key) return lastOccupied.slice();
    previousKey = key;
    const occupied = [];
    lastOccupied = occupied;
    if (!wasOpen && !visible) return [];
    wasOpen = visible;
    if (overlay.width !== innerWidth || overlay.height !== innerHeight) {
      overlay.width = innerWidth;
      overlay.height = innerHeight;
    } else ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const s of stations) if (s !== site || !visible) for (const e of s.doors) e.button.hidden = true;
    if (!visible || !site) return [];
    const project = (pt) => view.projectGround(pt);
    const ring = site.ring.map(project);
    ctx.beginPath();
    ring.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.closePath();
    ctx.fillStyle = "#4ee4c522";
    ctx.fill();
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#fffdf2";
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.lineWidth = 2.8;
    ctx.strokeStyle = "#006452";
    ctx.stroke();
    const weight = (e) => (e === entry ? 2 : Number(e.kind === "Elevator"));
    const doors = [...site.doors].sort((a, b) => weight(b) - weight(a));
    const ui = document.querySelector("section").getBoundingClientRect();
    for (const e of doors) {
      const [x, y, z] = project(e.at);
      if (z > 1 || z < -1 || x < 0 || y < 0 || x > innerWidth || y > innerHeight) {
        e.button.hidden = true;
        continue;
      }
      const b = e.button;
      let placed = false;
      for (const dy of [0, -46, 46, -92, 92, 138, -138, 184]) {
        const cx = Math.round(Math.min(innerWidth - 34, Math.max(34, x))),
          cy = Math.round(y + dy);
        if (
          cy < 32 ||
          cy > innerHeight - 35 ||
          (cx < ui.right + 34 && (cy < 97 || cy > ui.top - 22)) ||
          (cx > innerWidth - 100 && cy < 355)
        )
          continue;
        if (occupied.some(([l, t]) => Math.abs(l - cx + 31) < 65 && Math.abs(t - cy + 18) < 44)) continue;
        occupied.push([cx - 31, cy - 18, 62]);
        ctx.beginPath();
        if (e.landing) ctx.moveTo(...project(e.landing).slice(0, 2));
        else ctx.moveTo(x, y);
        ctx.lineTo(x, y);
        ctx.lineTo(cx, cy);
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 5;
        ctx.stroke();
        ctx.strokeStyle = "#00463e";
        ctx.lineWidth = 2;
        ctx.stroke();
        b.style.transform = "translate(" + cx + "px," + cy + "px) translate(-50%,-50%)";
        b.setAttribute("aria-pressed", String(entry === e));
        placed = true;
        break;
      }
      b.hidden = !placed;
    }
    return occupied.slice();
  }
  return {
    render,
    prepareView,
    setOutages(list) {
      lastKey = null;
      outages = Array.isArray(list) ? list.filter((o) => o && typeof o === "object") : [];
      refresh();
    },
    get window() {
      return active?.key;
    },
    get windows() {
      return windows;
    },
    get trains() {
      return [...cars.entries()].filter(([, m]) => m.visible && track).map(([v]) => v.id);
    },
    annotate,
    get open() {
      return visible;
    },
    get level() {
      return layer;
    },
    find,
  };
}
