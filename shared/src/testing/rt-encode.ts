// Test helper: encodes small GTFS-Realtime feeds so tests can build synthetic trips.
// Only the fields gtfsrt.ts reads.

class Writer {
  bytes: number[] = [];
  varint(n: number): this {
    let v = Math.floor(n);
    while (v >= 0x80) {
      this.bytes.push((v % 0x80) | 0x80);
      v = Math.floor(v / 0x80);
    }
    this.bytes.push(v);
    return this;
  }
  key(field: number, wire: number): this {
    return this.varint(field * 8 + wire);
  }
  uint(field: number, n: number): this {
    return this.key(field, 0).varint(n);
  }
  bytesField(field: number, b: number[] | Uint8Array): this {
    this.key(field, 2).varint(b.length);
    for (const x of b) this.bytes.push(x);
    return this;
  }
  string(field: number, s: string): this {
    return this.bytesField(field, new TextEncoder().encode(s));
  }
  msg(field: number, w: Writer): this {
    return this.bytesField(field, w.bytes);
  }
  float(field: number, f: number): this {
    this.key(field, 5);
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, f, true);
    for (const x of b) this.bytes.push(x);
    return this;
  }
}

export interface EncTrip {
  tripId: string;
  routeId?: string;
  directionId?: number;
  startDate?: string;
  startTime?: string;
  /** 3 is canceled. */
  relationship?: number;
}

export interface EncTripUpdate {
  trip: EncTrip;
  vehicleId?: string;
  timestamp?: number;
  /** Relationship 1 is skipped. */
  stops: { stopId: string; arrival?: number; departure?: number; relationship?: number; sequence?: number }[];
}

export interface EncVehicle {
  vehicleId: string;
  label?: string;
  trip?: EncTrip;
  lat: number;
  lon: number;
  bearing?: number;
  timestamp: number;
  stopId?: string;
  sequence?: number;
  status?: number;
}

export interface EncAlert {
  id?: string;
  /** By language, "" for none. */
  header?: Record<string, string>;
  description?: Record<string, string>;
  url?: string;
  effect?: number;
  periods?: { start?: number; end?: number }[];
  informed?: { agencyId?: string; routeId?: string; routeType?: number; stopId?: string; directionId?: number; trip?: EncTrip }[];
}

const texts = (by: Record<string, string>) => {
  const w = new Writer();
  for (const [language, text] of Object.entries(by)) {
    const t = new Writer().string(1, text);
    if (language) t.string(2, language);
    w.msg(1, t);
  }
  return w;
};

function alert(a: EncAlert): Writer {
  const w = new Writer();
  for (const { start, end } of a.periods ?? []) {
    const p = new Writer();
    if (start !== undefined) p.uint(1, start);
    if (end !== undefined) p.uint(2, end);
    w.msg(1, p);
  }
  for (const e of a.informed ?? []) {
    const i = new Writer();
    if (e.agencyId) i.string(1, e.agencyId);
    if (e.routeId) i.string(2, e.routeId);
    if (e.routeType !== undefined) i.uint(3, e.routeType);
    if (e.trip) i.msg(4, trip(e.trip));
    if (e.stopId) i.string(5, e.stopId);
    if (e.directionId !== undefined) i.uint(6, e.directionId);
    w.msg(5, i);
  }
  if (a.effect !== undefined) w.uint(7, a.effect);
  if (a.url) w.msg(8, texts({ "": a.url }));
  if (a.header) w.msg(10, texts(a.header));
  if (a.description) w.msg(11, texts(a.description));
  return w;
}

function trip(t: EncTrip): Writer {
  const w = new Writer().string(1, t.tripId);
  if (t.startTime) w.string(2, t.startTime);
  if (t.startDate) w.string(3, t.startDate);
  if (t.relationship !== undefined) w.uint(4, t.relationship);
  if (t.routeId) w.string(5, t.routeId);
  if (t.directionId !== undefined) w.uint(6, t.directionId);
  return w;
}

export function encodeFeed(timestamp: number, opts: { tripUpdates?: EncTripUpdate[]; vehicles?: EncVehicle[]; alerts?: EncAlert[] }): Uint8Array {
  const feed = new Writer().msg(1, new Writer().string(1, "2.0").uint(3, timestamp));
  let n = 0;
  for (const tu of opts.tripUpdates ?? []) {
    const u = new Writer().msg(1, trip(tu.trip));
    for (const s of tu.stops) {
      const stu = new Writer();
      if (s.sequence !== undefined) stu.uint(1, s.sequence);
      if (s.arrival !== undefined) stu.msg(2, new Writer().uint(2, s.arrival));
      if (s.departure !== undefined) stu.msg(3, new Writer().uint(2, s.departure));
      stu.string(4, s.stopId);
      if (s.relationship !== undefined) stu.uint(5, s.relationship);
      u.msg(2, stu);
    }
    if (tu.vehicleId) u.msg(3, new Writer().string(1, tu.vehicleId));
    if (tu.timestamp !== undefined) u.uint(4, tu.timestamp);
    feed.msg(2, new Writer().string(1, `e${n++}`).msg(3, u));
  }
  for (const v of opts.vehicles ?? []) {
    const vp = new Writer();
    if (v.trip) vp.msg(1, trip(v.trip));
    const pos = new Writer().float(1, v.lat).float(2, v.lon);
    if (v.bearing !== undefined) pos.float(3, v.bearing);
    vp.msg(2, pos).uint(5, v.timestamp);
    if (v.sequence !== undefined) vp.uint(3, v.sequence);
    if (v.status !== undefined) vp.uint(4, v.status);
    if (v.stopId) vp.string(7, v.stopId);
    vp.msg(8, new Writer().string(1, v.vehicleId).string(2, v.label ?? v.vehicleId));
    feed.msg(2, new Writer().string(1, `e${n++}`).msg(4, vp));
  }
  for (const a of opts.alerts ?? []) feed.msg(2, new Writer().string(1, a.id ?? `e${n++}`).msg(5, alert(a)));
  return new Uint8Array(feed.bytes);
}
