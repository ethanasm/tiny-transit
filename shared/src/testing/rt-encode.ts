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
}

export interface EncTripUpdate {
  trip: EncTrip;
  vehicleId?: string;
  stops: { stopId: string; arrival?: number; departure?: number }[];
}

export interface EncVehicle {
  vehicleId: string;
  label?: string;
  trip?: EncTrip;
  lat: number;
  lon: number;
  bearing?: number;
  timestamp: number;
}

function trip(t: EncTrip): Writer {
  const w = new Writer().string(1, t.tripId);
  if (t.routeId) w.string(5, t.routeId);
  if (t.directionId !== undefined) w.uint(6, t.directionId);
  return w;
}

export function encodeFeed(timestamp: number, opts: { tripUpdates?: EncTripUpdate[]; vehicles?: EncVehicle[] }): Uint8Array {
  const feed = new Writer().msg(1, new Writer().string(1, "2.0").uint(3, timestamp));
  let n = 0;
  for (const tu of opts.tripUpdates ?? []) {
    const u = new Writer().msg(1, trip(tu.trip));
    for (const s of tu.stops) {
      const stu = new Writer();
      if (s.arrival !== undefined) stu.msg(2, new Writer().uint(2, s.arrival));
      if (s.departure !== undefined) stu.msg(3, new Writer().uint(2, s.departure));
      stu.string(4, s.stopId);
      u.msg(2, stu);
    }
    if (tu.vehicleId) u.msg(3, new Writer().string(1, tu.vehicleId));
    feed.msg(2, new Writer().string(1, `e${n++}`).msg(3, u));
  }
  for (const v of opts.vehicles ?? []) {
    const vp = new Writer();
    if (v.trip) vp.msg(1, trip(v.trip));
    const pos = new Writer().float(1, v.lat).float(2, v.lon);
    if (v.bearing !== undefined) pos.float(3, v.bearing);
    vp.msg(2, pos).uint(5, v.timestamp);
    vp.msg(8, new Writer().string(1, v.vehicleId).string(2, v.label ?? v.vehicleId));
    feed.msg(2, new Writer().string(1, `e${n++}`).msg(4, vp));
  }
  return new Uint8Array(feed.bytes);
}
