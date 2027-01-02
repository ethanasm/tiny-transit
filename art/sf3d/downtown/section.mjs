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

// Restrict both mesh work and the second pass to one local window. Keep
// the source vertices, including exactly straight runs. Cap the open ends.
export function windowFor(route, point, level, previous) {
  const center = match(route, ...point);
  if (center.error > 230) return null;
  const bin = Math.round(center.distance / 64);
  const key = route.id + "/" + level + "/" + bin;
  if (previous?.key === key) return previous;
  const indices = route.distances.flatMap((d, i) => (Math.abs(d - bin * 64) <= 192 ? [i] : []));
  if (indices.length < 2) return null;
  const start = indices[0],
    end = indices.at(-1);
  const points = route.points.slice(start, end + 1);
  if (!points.some((p) => onLevel(p[3], level))) return null;
  return {
    key,
    route: prepare({ points, line: route.line }),
    start: route.distances[start],
    end: route.distances[end],
  };
}
function inView(p, view) {
  const [x, y, z] = view.projectGround(p);
  if (z > 1 || z < -1) return 0;
  return T.MathUtils.smoothstep(Math.min(x, y, innerWidth - x, innerHeight - y), 0, 44);
}
function inFrame(route, layer, view) {
  let best = 0;
  for (const p of route.points) {
    if (!onLevel(p[3], layer)) continue;
    best = Math.max(best, inView(p, view));
    if (best === 1) break;
  }
  return best;
}
const names = { metro: "Muni Metro", bart: "BART", central: "Central Subway" };
export function section(view, renderer, stations, trip, data, rail, refresh, choose) {
  const $ = (id) => document.getElementById(id);
  const root = new T.Scene();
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
        if (s !== site || b.hidden || !access) return;
        pick(e, false);
      };
      $("labels").append(b);
      e.button = b;
    }
  }
  for (const id of Object.keys(names)) {
    $(id).onclick = () => {
      if (!site || !access || $(id).hidden) return;
      const destination =
        site.names.length === 1 ? site.names[0] : id === "central" ? "Union Square" : "Powell";
      const stop = data.stops.find((s) => s.name === destination);
      if (stop) choose(stop, true, id);
    };
  }

  // The stop export groups Union Square’s T platforms under Muni Metro.
  function platform(stop, level) {
    const mode = level === "central" ? "metro" : level;
    return data.stops.find((s) => s.name === stop.name && s.level === mode) ?? stop;
  }
  function pick(door, move) {
    entry = door;
    if (move) {
      view.center.set(...(door ?? platform(owner, layer)).at);
      view.zoom = door ? Math.max(16, view.zoom) : 9;
      view.update();
    }
    lastKey = null;
    syncAccess();
    refresh();
  }
  // Publish a new select in the same turn as the new station and heading.
  // A late native-picker event still targets the detached control.
  function select(v, requested, reset = false) {
    if (!reset && owner === v && !requested && (!v?.route || layer === layerFor(v))) return;
    const previous = site;
    owner = v;
    site = find(v);
    entry = null;
    layer = requested ?? (site || v?.route ? layerFor(v) : null);
    lastKey = null;
    previousKey = accessKey = null;
    if (previous) for (const door of previous.doors) door.button.hidden = true;
    access = !!site && view.zoom >= 5;
    visible = false;
    if (previous || site) {
      const old = $("entrances");
      const list = old.cloneNode(false);
      list.add(new Option("Station access", ""));
      $("doorList").replaceChildren();
      if (site) {
        $("connection").textContent =
          (site.names.length > 1
            ? "Powell and Union Square share a passage. Muni Metro and BART serve Powell. The T serves Union Square. "
            : "Muni Metro runs above BART. ") +
          "Entrance types from 511 station diagram " +
          site.source.split("/").at(-2) +
          ".";
        for (const e of site.doors) {
          const item = document.createElement("p");
          item.textContent = e.button.title + (e.landing ? " · landing mapped" : " · landing unknown");
          $("doorList").append(item);
          const label = site.names.length > 1 ? e.button.title : [e.ref, e.kind].filter(Boolean).join(" · ");
          list.add(new Option(label, String(e.node)));
        }
        list.onchange = () => {
          if (owner !== v || list !== $("entrances") || !access || list.selectedIndex < 0) return;
          const door = site.doors.find((e) => String(e.node) === list.value);
          if (list.value && !door) return;
          pick(door, true);
        };
      }
      old.replaceWith(list);
    }
    syncAccess();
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
  let lastKey,
    accessKey,
    access = false,
    strength = 0,
    baseStrength = 0;
  function syncAccess(outage = entry && getOutage(entry)) {
    const key = [visible, access, layer, entry?.node, owner?.held, outage?.agency, outage?.asOf].join("/");
    if (accessKey === key) return;
    accessKey = key;
    const panel = visible || access;
    $("levels").hidden = $("entrances").hidden = $("accessInfo").hidden = !access;
    $("readout").hidden = !panel;
    const value = entry ? String(entry.node) : "";
    if ($("entrances").value !== value) $("entrances").value = value;
    const alert = access && outage;
    $("outage").hidden = !alert;
    const status = alert
      ? alert.agency + " · Outage reported " + new Date(alert.asOf).toLocaleTimeString()
      : "";
    if ($("outage").textContent !== status) $("outage").textContent = status;
    if (access)
      for (const id of Object.keys(names)) {
        $(id).hidden = id === "central" && !site.names.includes("Union Square");
        $(id).setAttribute("aria-pressed", String(id === layer));
      }
    const note = !panel
      ? ""
      : entry
        ? [entry.ref, entry.kind, alert ? "See outage" : "Status unknown"].filter(Boolean).join(" · ")
        : names[layer] + " · Schematic depth" + (owner?.held ? " · Last position" : "");
    if ($("readout").textContent !== note) $("readout").textContent = note;
  }
  function prepareView(v) {
    select(v);
    const outage = entry && getOutage(entry);
    const key = [
      view.revision,
      v?.route ? Math.floor(v.distance / 2) : "",
      layer,
      entry?.node,
      owner?.id,
      v?.held,
      v?.level,
      outage?.asOf,
      outage?.agency,
    ].join("/");
    // Reuse the local window between two-metre steps. Keep the portal fade continuous.
    if (key === lastKey && v?.level === "portal") {
      strength = baseStrength * rail.exposure(v);
      return;
    }
    if (key === lastKey) return;
    lastKey = key;
    const point = [view.center.x, view.center.y];
    const focus = entry?.at ?? owner?.at;
    const distance = focus ? Math.hypot(focus[0] - point[0], focus[1] - point[1]) : Infinity;
    const near = !!layer && view.zoom >= 5 && distance < 230;
    const line = { bart: "Yellow", metro: "N", central: "T" }[layer];
    const route =
      near &&
      (v?.route && !v.fixed
        ? v.route
        : data.routes.find((r) => r.line === line && r.direction === "outbound"));
    let next = route ? windowFor(route, point, layer, active) : null;
    // A nearby centerline can still be outside a zoomed or rotated viewport.
    // Bound both the section and the foreground treatment to the local scene.
    const weight = next ? inFrame(next.route, layer, view) : 0;
    const amount = (1 - T.MathUtils.smoothstep(distance, 145, 230)) * weight;
    const local = near && amount > 0;
    access = !!site && near && (local || (!!entry && inView(entry.at, view) > 0));
    visible = local;
    baseStrength = local && !view.motion.matches ? amount : 0;
    strength = baseStrength * rail.exposure(v);
    if (!local || view.motion.matches) next = null;
    syncAccess(outage);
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

    for (const item of trip.items) {
      if (!onLevel(item.level, layer) || item.future || (item.held && v !== item)) continue;
      const snap = match(active.route, ...item.at);
      if (snap.error > 0.5) continue;
      rail.place(item, root);
    }
    track.material.opacity = strength;
    track.material.transparent = strength < 1;
    track.material.depthWrite = strength === 1;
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
    const key = [view.revision, owner?.id, entry?.node, access, layer].join("/");
    if (previousKey === key) return lastOccupied.slice();
    previousKey = key;
    const occupied = [];
    lastOccupied = occupied;
    if (!wasOpen && !access) return [];
    wasOpen = access;
    if (overlay.width !== innerWidth || overlay.height !== innerHeight) {
      overlay.width = innerWidth;
      overlay.height = innerHeight;
    } else ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const s of stations) if (s !== site || !access) for (const e of s.doors) e.button.hidden = true;
    if (!access || !site) return [];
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
    select,
    platform,
    get strength() {
      return strength;
    },
    get node() {
      return entry?.node ?? null;
    },
    setOutages(list) {
      lastKey = null;
      outages = Array.isArray(list) ? list.filter((o) => o && typeof o === "object") : [];
      syncAccess();
      refresh();
    },
    get window() {
      return active?.key;
    },
    get windows() {
      return windows;
    },
    get trains() {
      return track ? rail.visibleIn(root) : [];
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
