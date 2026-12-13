// A small decoder for the parts of GTFS-Realtime this project reads.
// Hand-written so it runs anywhere (Workers included) with no dependency and no eval.
// Field numbers follow https://gtfs.org/realtime/proto/.

export class FeedDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FeedDecodeError";
  }
}

export interface RtTrip {
  tripId: string;
  routeId: string;
  directionId: number | null;
  startDate: string;
  scheduleRelationship: number; // 0 scheduled, 1 added, 2 unscheduled, 3 canceled
}

export interface RtStopTimeUpdate {
  stopSequence: number | null;
  stopId: string;
  arrival: number | null; // unix seconds
  departure: number | null;
  scheduleRelationship: number; // 0 scheduled, 1 skipped, 2 no data
}

export interface RtTripUpdate {
  trip: RtTrip;
  vehicleId: string;
  vehicleLabel: string;
  timestamp: number | null;
  stopTimeUpdates: RtStopTimeUpdate[];
}

export interface RtVehiclePosition {
  trip: RtTrip | null;
  vehicleId: string;
  vehicleLabel: string;
  position: { lat: number; lon: number; bearing: number | null; speed: number | null } | null;
  timestamp: number | null;
  stopId: string;
  currentStatus: number | null;
}

export interface RtEntity {
  id: string;
  tripUpdate: RtTripUpdate | null;
  vehicle: RtVehiclePosition | null;
}

export interface RtFeed {
  timestamp: number;
  entities: RtEntity[];
}

class Reader {
  pos: number;
  constructor(
    readonly buf: Uint8Array,
    start: number,
    readonly end: number,
  ) {
    this.pos = start;
  }

  done(): boolean {
    return this.pos >= this.end;
  }

  varint(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) throw new FeedDecodeError("truncated varint");
      const b = this.buf[this.pos++]!;
      result += (b & 0x7f) * mul;
      if (b < 0x80) return result;
      mul *= 128;
    }
    throw new FeedDecodeError("varint too long");
  }

  /** Reads a field key; returns [field number, wire type]. */
  key(): [number, number] {
    const k = this.varint();
    const field = Math.floor(k / 8);
    const wire = k % 8;
    if (field === 0 || (wire !== 0 && wire !== 1 && wire !== 2 && wire !== 5)) {
      throw new FeedDecodeError(`bad field key ${k}`);
    }
    return [field, wire];
  }

  sub(): Reader {
    const len = this.varint();
    const start = this.pos;
    if (start + len > this.end) throw new FeedDecodeError("truncated message");
    this.pos = start + len;
    return new Reader(this.buf, start, start + len);
  }

  string(): string {
    const r = this.sub();
    return decoder.decode(this.buf.subarray(r.pos, r.end));
  }

  float(): number {
    if (this.pos + 4 > this.end) throw new FeedDecodeError("truncated float");
    const v = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 4).getFloat32(0, true);
    this.pos += 4;
    return v;
  }

  skip(wire: number): void {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.sub();
    else if (wire === 5) this.pos += 4;
    if (this.pos > this.end) throw new FeedDecodeError("truncated field");
  }
}

const decoder = new TextDecoder("utf-8", { fatal: false });

function need(wire: number, expected: number): void {
  if (wire !== expected) throw new FeedDecodeError(`wire type ${wire}, expected ${expected}`);
}

function readTrip(r: Reader): RtTrip {
  const t: RtTrip = { tripId: "", routeId: "", directionId: null, startDate: "", scheduleRelationship: 0 };
  while (!r.done()) {
    const [f, w] = r.key();
    if (f === 1) (need(w, 2), (t.tripId = r.string()));
    else if (f === 3) (need(w, 2), (t.startDate = r.string()));
    else if (f === 4) (need(w, 0), (t.scheduleRelationship = r.varint()));
    else if (f === 5) (need(w, 2), (t.routeId = r.string()));
    else if (f === 6) (need(w, 0), (t.directionId = r.varint()));
    else r.skip(w);
  }
  return t;
}

function readVehicleDescriptor(r: Reader): { id: string; label: string } {
  const v = { id: "", label: "" };
  while (!r.done()) {
    const [f, w] = r.key();
    if (f === 1) (need(w, 2), (v.id = r.string()));
    else if (f === 2) (need(w, 2), (v.label = r.string()));
    else r.skip(w);
  }
  return v;
}

/** StopTimeEvent: returns its absolute time, or null when the event carries only a delay. */
function readEventTime(r: Reader): number | null {
  let time: number | null = null;
  while (!r.done()) {
    const [f, w] = r.key();
    if (f === 2) (need(w, 0), (time = r.varint()));
    else r.skip(w);
  }
  return time || null;
}

function readStopTimeUpdate(r: Reader): RtStopTimeUpdate {
  const s: RtStopTimeUpdate = { stopSequence: null, stopId: "", arrival: null, departure: null, scheduleRelationship: 0 };
  while (!r.done()) {
    const [f, w] = r.key();
    if (f === 1) (need(w, 0), (s.stopSequence = r.varint()));
    else if (f === 2) (need(w, 2), (s.arrival = readEventTime(r.sub())));
    else if (f === 3) (need(w, 2), (s.departure = readEventTime(r.sub())));
    else if (f === 4) (need(w, 2), (s.stopId = r.string()));
    else if (f === 5) (need(w, 0), (s.scheduleRelationship = r.varint()));
    else r.skip(w);
  }
  return s;
}

function readTripUpdate(r: Reader): RtTripUpdate {
  const t: RtTripUpdate = {
    trip: { tripId: "", routeId: "", directionId: null, startDate: "", scheduleRelationship: 0 },
    vehicleId: "",
    vehicleLabel: "",
    timestamp: null,
    stopTimeUpdates: [],
  };
  while (!r.done()) {
    const [f, w] = r.key();
    if (f === 1) (need(w, 2), (t.trip = readTrip(r.sub())));
    else if (f === 2) (need(w, 2), t.stopTimeUpdates.push(readStopTimeUpdate(r.sub())));
    else if (f === 3) {
      need(w, 2);
      const v = readVehicleDescriptor(r.sub());
      t.vehicleId = v.id;
      t.vehicleLabel = v.label;
    } else if (f === 4) (need(w, 0), (t.timestamp = r.varint()));
    else r.skip(w);
  }
  return t;
}

function readPosition(r: Reader): NonNullable<RtVehiclePosition["position"]> {
  const p = { lat: NaN, lon: NaN, bearing: null as number | null, speed: null as number | null };
  while (!r.done()) {
    const [f, w] = r.key();
    if (f === 1) (need(w, 5), (p.lat = r.float()));
    else if (f === 2) (need(w, 5), (p.lon = r.float()));
    else if (f === 3) (need(w, 5), (p.bearing = r.float()));
    else if (f === 5) (need(w, 5), (p.speed = r.float()));
    else r.skip(w);
  }
  return p;
}

function readVehiclePosition(r: Reader): RtVehiclePosition {
  const v: RtVehiclePosition = {
    trip: null,
    vehicleId: "",
    vehicleLabel: "",
    position: null,
    timestamp: null,
    stopId: "",
    currentStatus: null,
  };
  while (!r.done()) {
    const [f, w] = r.key();
    if (f === 1) (need(w, 2), (v.trip = readTrip(r.sub())));
    else if (f === 2) (need(w, 2), (v.position = readPosition(r.sub())));
    else if (f === 4) (need(w, 0), (v.currentStatus = r.varint()));
    else if (f === 5) (need(w, 0), (v.timestamp = r.varint()));
    else if (f === 7) (need(w, 2), (v.stopId = r.string()));
    else if (f === 8) {
      need(w, 2);
      const d = readVehicleDescriptor(r.sub());
      v.vehicleId = d.id;
      v.vehicleLabel = d.label;
    } else r.skip(w);
  }
  return v;
}

function readEntity(r: Reader): RtEntity {
  const e: RtEntity = { id: "", tripUpdate: null, vehicle: null };
  while (!r.done()) {
    const [f, w] = r.key();
    if (f === 1) (need(w, 2), (e.id = r.string()));
    else if (f === 3) (need(w, 2), (e.tripUpdate = readTripUpdate(r.sub())));
    else if (f === 4) (need(w, 2), (e.vehicle = readVehiclePosition(r.sub())));
    else r.skip(w);
  }
  return e;
}

function readHeader(r: Reader): { version: string; timestamp: number } {
  const h = { version: "", timestamp: 0 };
  while (!r.done()) {
    const [f, w] = r.key();
    if (f === 1) (need(w, 2), (h.version = r.string()));
    else if (f === 3) (need(w, 0), (h.timestamp = r.varint()));
    else r.skip(w);
  }
  return h;
}

/** Decodes a GTFS-Realtime FeedMessage. Throws FeedDecodeError for anything that is not one. */
export function decodeFeed(bytes: Uint8Array): RtFeed {
  const r = new Reader(bytes, 0, bytes.length);
  let header: { version: string; timestamp: number } | null = null;
  const entities: RtEntity[] = [];
  try {
    while (!r.done()) {
      const [f, w] = r.key();
      if (f === 1) (need(w, 2), (header = readHeader(r.sub())));
      else if (f === 2) (need(w, 2), entities.push(readEntity(r.sub())));
      else r.skip(w);
    }
  } catch (err) {
    if (err instanceof FeedDecodeError) throw err;
    throw new FeedDecodeError(String(err));
  }
  if (!header || !header.version) throw new FeedDecodeError("no feed header");
  return { timestamp: header.timestamp, entities };
}
