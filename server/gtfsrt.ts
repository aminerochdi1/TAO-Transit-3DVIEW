// Minimal GTFS-Realtime decoder: only the fields this app uses.
// Field numbers from gtfs-realtime.proto (github.com/google/transit, gtfs-realtime/proto).
// Written by hand to avoid a protobuf dependency for ~10 fields.

class Reader {
  pos = 0;
  constructor(private buf: Buffer, private end = buf.length) {}

  more(): boolean {
    return this.pos < this.end;
  }

  varint(): number {
    let result = 0;
    let shift = 1;
    for (;;) {
      const b = this.buf[this.pos++];
      result += (b & 0x7f) * shift;
      if (b < 0x80) return result;
      shift *= 128;
    }
  }

  // Returns [fieldNumber, wireType].
  tag(): [number, number] {
    const t = this.varint();
    return [Math.floor(t / 8), t & 7];
  }

  bytes(): Reader {
    const len = this.varint();
    const sub = new Reader(this.buf, this.pos + len);
    sub.pos = this.pos;
    this.pos += len;
    return sub;
  }

  string(): string {
    const len = this.varint();
    const s = this.buf.toString('utf8', this.pos, this.pos + len);
    this.pos += len;
    return s;
  }

  float(): number {
    const v = this.buf.readFloatLE(this.pos);
    this.pos += 4;
    return v;
  }

  // int32 as varint: negative values take 10 bytes (64-bit two's complement); the low 32 bits hold the value.
  int32(): number {
    let low = 0;
    let shift = 0;
    for (;;) {
      const b = this.buf[this.pos++];
      if (shift < 32) low |= (b & 0x7f) << shift;
      shift += 7;
      if (b < 0x80) return low | 0;
    }
  }

  skip(wire: number): void {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) {
      const len = this.varint(); // read first: `pos += varint()` would use the old pos
      this.pos += len;
    }
    else if (wire === 5) this.pos += 4;
    else throw new Error(`Unsupported protobuf wire type ${wire}`);
  }
}

function eachField(r: Reader, fn: (field: number, wire: number) => boolean): void {
  while (r.more()) {
    const [field, wire] = r.tag();
    if (!fn(field, wire)) r.skip(wire);
  }
}

export type Trip = { tripId?: string; routeId?: string; directionId?: number };

function readTrip(r: Reader): Trip {
  const t: Trip = {};
  eachField(r, (f, w) => {
    if (f === 1 && w === 2) t.tripId = r.string();
    else if (f === 5 && w === 2) t.routeId = r.string();
    else if (f === 6 && w === 0) t.directionId = r.varint();
    else return false;
    return true;
  });
  return t;
}

function readVehicleId(r: Reader): { id?: string; label?: string } {
  const v: { id?: string; label?: string } = {};
  eachField(r, (f, w) => {
    if (f === 1 && w === 2) v.id = r.string();
    else if (f === 2 && w === 2) v.label = r.string();
    else return false;
    return true;
  });
  return v;
}

export type VehiclePosition = {
  entityId: string;
  vehicleId?: string;
  trip: Trip;
  lat: number;
  lon: number;
  bearing?: number;
  speed?: number; // m/s, if the operator sends it
  timestamp?: number; // unix seconds
};

export type StopTimeUpdate = {
  stopSequence?: number;
  stopId?: string;
  arrivalDelay?: number;
  arrivalTime?: number;
  departureDelay?: number;
  departureTime?: number;
  skipped?: boolean;
};

export type TripUpdate = { trip: Trip; delay?: number; stops: StopTimeUpdate[] };

export type Feed<T> = { timestamp?: number; items: T[] };

function readFeed<T>(buf: Buffer, entityField: number, read: (r: Reader, id: string) => T | undefined): Feed<T> {
  const r = new Reader(buf);
  const feed: Feed<T> = { items: [] };
  eachField(r, (f, w) => {
    if (f === 1 && w === 2) {
      const h = r.bytes();
      eachField(h, (hf, hw) => (hf === 3 && hw === 0 ? ((feed.timestamp = h.varint()), true) : false));
    } else if (f === 2 && w === 2) {
      const e = r.bytes();
      let id = '';
      let body: Reader | undefined;
      let deleted = false;
      eachField(e, (ef, ew) => {
        if (ef === 1 && ew === 2) id = e.string();
        else if (ef === 2 && ew === 0) deleted = e.varint() === 1;
        else if (ef === entityField && ew === 2) body = e.bytes();
        else return false;
        return true;
      });
      if (body && !deleted) {
        const item = read(body, id);
        if (item) feed.items.push(item);
      }
    } else return false;
    return true;
  });
  return feed;
}

export function decodeVehiclePositions(buf: Buffer): Feed<VehiclePosition> {
  return readFeed(buf, 4, (r, id) => {
    let trip: Trip = {};
    let vehicleId: string | undefined;
    let lat: number | undefined;
    let lon: number | undefined;
    let bearing: number | undefined;
    let speed: number | undefined;
    let timestamp: number | undefined;
    eachField(r, (f, w) => {
      if (f === 1 && w === 2) trip = readTrip(r.bytes());
      else if (f === 8 && w === 2) vehicleId = readVehicleId(r.bytes()).id;
      else if (f === 5 && w === 0) timestamp = r.varint();
      else if (f === 2 && w === 2) {
        const p = r.bytes();
        eachField(p, (pf, pw) => {
          if (pf === 1 && pw === 5) lat = p.float();
          else if (pf === 2 && pw === 5) lon = p.float();
          else if (pf === 3 && pw === 5) bearing = p.float();
          else if (pf === 5 && pw === 5) speed = p.float();
          else return false;
          return true;
        });
      } else return false;
      return true;
    });
    if (lat === undefined || lon === undefined) return undefined;
    return { entityId: id, vehicleId, trip, lat, lon, bearing, speed, timestamp };
  });
}

function readStopTimeEvent(r: Reader): { delay?: number; time?: number } {
  const ev: { delay?: number; time?: number } = {};
  eachField(r, (f, w) => {
    if (f === 1 && w === 0) ev.delay = r.int32();
    else if (f === 2 && w === 0) ev.time = r.varint();
    else return false;
    return true;
  });
  return ev;
}

export function decodeTripUpdates(buf: Buffer): Feed<TripUpdate> {
  return readFeed(buf, 3, (r) => {
    const tu: TripUpdate = { trip: {}, stops: [] };
    eachField(r, (f, w) => {
      if (f === 1 && w === 2) tu.trip = readTrip(r.bytes());
      else if (f === 5 && w === 0) tu.delay = r.int32();
      else if (f === 2 && w === 2) {
        const s = r.bytes();
        const u: StopTimeUpdate = {};
        eachField(s, (sf, sw) => {
          if (sf === 1 && sw === 0) u.stopSequence = s.varint();
          else if (sf === 4 && sw === 2) u.stopId = s.string();
          else if (sf === 5 && sw === 0) u.skipped = s.varint() === 1; // SKIPPED
          else if (sf === 2 && sw === 2) {
            const ev = readStopTimeEvent(s.bytes());
            u.arrivalDelay = ev.delay;
            u.arrivalTime = ev.time;
          } else if (sf === 3 && sw === 2) {
            const ev = readStopTimeEvent(s.bytes());
            u.departureDelay = ev.delay;
            u.departureTime = ev.time;
          } else return false;
          return true;
        });
        tu.stops.push(u);
      } else return false;
      return true;
    });
    return tu.trip.tripId ? tu : undefined;
  });
}
