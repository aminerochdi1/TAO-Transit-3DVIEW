import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { distanceM, STOP_GROUP_M, stopBaseName } from '../shared/stops.js';

// Static TAO GTFS (folder gtfs/ at the project root): lines, trips, stops and today's timetable.
// stop_times.txt is ~145 MB, so only the trips running today (and yesterday's after-midnight trips) are kept.

export type Route = { id: string; ref: string; name: string; mode: 'tram' | 'bus'; color: string; textColor: string };
export type Trip = { routeId: string; serviceId: string; directionId: number; shapeId: string };
export type Stop = { id: string; name: string; lat: number; lon: number };

// One scheduled call of a trip at a stop. `dep` is seconds after midnight of the service day being served
// (negative-offset rows come from yesterday's trips that run past midnight).
export type Call = { tripId: string; dep: number; seq: number; last: boolean };

// A trip's stops in order, times in seconds after midnight of the service day being served.
export type TripStop = { stopId: string; arr: number; dep: number };

export type Timetable = {
  date: string; // YYYYMMDD (Europe/Paris)
  byStop: Map<string, Call[]>;
  byTrip: Map<string, TripStop[]>;
  destination: Map<string, string>; // trip_id -> last stop name
};

export type Gtfs = {
  routes: Map<string, Route>;
  trips: Map<string, Trip>;
  stops: Map<string, Stop>;
  services: Map<string, Set<string>>; // date -> service_ids
};

// CSV line with optional double-quoted fields.
function splitCsv(line: string): string[] {
  if (!line.includes('"')) return line.split(',');
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

async function eachRow(file: string, fn: (row: Record<string, string>) => void): Promise<void> {
  const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  let header: string[] | undefined;
  for await (const raw of rl) {
    const line = header ? raw : raw.replace(/^﻿/, '');
    if (!line) continue;
    const cells = splitCsv(line);
    if (!header) { header = cells; continue; }
    const row: Record<string, string> = {};
    for (let i = 0; i < header.length; i++) row[header[i]] = cells[i] ?? '';
    fn(row);
  }
}

export async function loadGtfs(dir: string): Promise<Gtfs> {
  const routes = new Map<string, Route>();
  await eachRow(path.join(dir, 'routes.txt'), (r) => {
    routes.set(r.route_id, {
      id: r.route_id,
      ref: r.route_short_name,
      name: r.route_long_name,
      mode: r.route_type === '0' ? 'tram' : 'bus',
      color: `#${r.route_color || '888888'}`,
      textColor: `#${r.route_text_color || 'FFFFFF'}`,
    });
  });
  const trips = new Map<string, Trip>();
  await eachRow(path.join(dir, 'trips.txt'), (r) => {
    trips.set(r.trip_id, { routeId: r.route_id, serviceId: r.service_id, directionId: Number(r.direction_id), shapeId: r.shape_id });
  });
  const stops = new Map<string, Stop>();
  await eachRow(path.join(dir, 'stops.txt'), (r) => {
    stops.set(r.stop_id, { id: r.stop_id, name: r.stop_name, lat: Number(r.stop_lat), lon: Number(r.stop_lon) });
  });
  // This feed has no calendar.txt: calendar_dates.txt lists every running date (exception_type 1).
  const services = new Map<string, Set<string>>();
  await eachRow(path.join(dir, 'calendar_dates.txt'), (r) => {
    if (r.exception_type !== '1') return;
    let set = services.get(r.date);
    if (!set) services.set(r.date, (set = new Set()));
    set.add(r.service_id);
  });
  return { routes, trips, stops, services };
}

const toSecs = (t: string): number => {
  const [h, m, s] = t.split(':');
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
};

export function previousDate(date: string): string {
  const d = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)) - 1));
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

export async function loadTimetable(dir: string, gtfs: Gtfs, date: string): Promise<Timetable> {
  const today = gtfs.services.get(date) ?? new Set<string>();
  const yesterday = gtfs.services.get(previousDate(date)) ?? new Set<string>();
  const byStop = new Map<string, Call[]>();
  const lastStop = new Map<string, { seq: number; stopId: string }>();
  const rows: { tripId: string; stopId: string; arr: number; dep: number; seq: number; pickup: boolean; yday: boolean }[] = [];
  const runningToday = new Set<string>();

  const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, 'stop_times.txt'), 'utf8'), crlfDelay: Infinity });
  let col: Record<string, number> | undefined;
  for await (const line of rl) {
    if (!line) continue;
    const c = line.split(',');
    if (!col) {
      col = Object.fromEntries(c.map((name, i) => [name.replace(/^﻿/, ''), i]));
      continue;
    }
    const tripId = c[col.trip_id];
    const trip = gtfs.trips.get(tripId);
    if (!trip) continue;
    const runsToday = today.has(trip.serviceId);
    const ranYesterday = yesterday.has(trip.serviceId);
    if (!runsToday && !ranYesterday) continue;
    const seq = Number(c[col.stop_sequence]);
    const stopId = c[col.stop_id];
    const last = lastStop.get(tripId);
    if (!last || seq > last.seq) lastStop.set(tripId, { seq, stopId });
    const dep = toSecs(c[col.departure_time] || c[col.arrival_time]);
    const arr = c[col.arrival_time] ? toSecs(c[col.arrival_time]) : dep;
    const pickup = c[col.pickup_type] !== '1';
    if (runsToday) {
      rows.push({ tripId, stopId, arr, dep, seq, pickup, yday: false });
      runningToday.add(tripId);
    }
    // Yesterday's trips matter only after midnight (GTFS times past 24:00:00).
    if (ranYesterday && dep >= 24 * 3600) rows.push({ tripId, stopId, arr: arr - 24 * 3600, dep: dep - 24 * 3600, seq, pickup, yday: true });
  }

  const byTripSeq = new Map<string, (TripStop & { seq: number })[]>();
  for (const r of rows) {
    // A trip running both days keeps today's run here (yesterday's late run still counts at the stops).
    if (r.yday && runningToday.has(r.tripId)) continue;
    let list = byTripSeq.get(r.tripId);
    if (!list) byTripSeq.set(r.tripId, (list = []));
    list.push({ stopId: r.stopId, arr: r.arr, dep: r.dep, seq: r.seq });
  }
  const byTrip = new Map<string, TripStop[]>();
  for (const [tripId, list] of byTripSeq) {
    list.sort((a, b) => a.seq - b.seq);
    byTrip.set(tripId, list.map(({ stopId, arr, dep }) => ({ stopId, arr, dep })));
  }

  for (const r of rows) {
    const isLast = lastStop.get(r.tripId)?.seq === r.seq;
    if (!r.pickup && !isLast) continue;
    let list = byStop.get(r.stopId);
    if (!list) byStop.set(r.stopId, (list = []));
    list.push({ tripId: r.tripId, dep: r.dep, seq: r.seq, last: isLast });
  }
  for (const list of byStop.values()) list.sort((a, b) => a.dep - b.dep);

  const destination = new Map<string, string>();
  for (const [tripId, l] of lastStop) destination.set(tripId, gtfs.stops.get(l.stopId)?.name ?? '');
  return { date, byStop, byTrip, destination };
}

// Current date and time in Orléans.
const parisFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
export function parisNow(now = new Date()): { date: string; secs: number; midnightMs: number } {
  const p = Object.fromEntries(parisFormat.formatToParts(now).map((x) => [x.type, x.value]));
  const secs = Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second);
  return { date: `${p.year}${p.month}${p.day}`, secs, midnightMs: Math.floor(now.getTime() / 1000) * 1000 - secs * 1000 };
}

// All the stops of the same place (both sides of the street, station platforms).
export function stopGroup(gtfs: Gtfs, stopId: string): Stop[] {
  const s = gtfs.stops.get(stopId);
  if (!s) return [];
  const base = stopBaseName(s.name);
  return [...gtfs.stops.values()].filter((o) => stopBaseName(o.name) === base && distanceM(o, s) <= STOP_GROUP_M);
}
