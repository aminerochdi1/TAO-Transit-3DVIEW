import { pointAt } from '../shared/geo';
import type { Departure, LiveVehicle, StopDepartures, StopSide, TripDetails } from '../shared/live';
import { distanceM, STOP_GROUP_M, stopBaseName } from '../shared/stops';
import { expandTrip, type CompactTimetable, type TimetableTrip } from '../shared/timetable';
import { compareLines, LINES, SHAPES } from './network';

// Timetable mode in the browser: vehicles placed on their routes by the timetable alone, and stop
// departures from the timetable. Uses the compact day timetable from GET /api/timetable (served from the
// device's saved copy when there is no connection, see sw.js and offline.ts).

const MIN_DWELL_S = { tram: 20, bus: 12 }; // same as the live timelines (server/tracks.ts)
const DEPARTURES_AHEAD_S = 3 * 3600;
const DEPARTURES_MAX = 8;

type Day = {
  date: string;
  midnight: number; // unix seconds
  stops: CompactTimetable['stops'];
  trips: TimetableTrip[];
  callsByStop: Map<number, { trip: number; pos: number }[]>; // stop index -> calls
  towards: Map<number, Map<string, number>>; // stop index -> destination -> trips today
};

const days = new Map<string, Promise<Day | undefined>>();

const dateFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
export const parisDate = (t = new Date()): string => dateFmt.format(t).replace(/-/g, '');
export function addDays(date: string, n: number): string {
  const t = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)) + n));
  return t.toISOString().slice(0, 10).replace(/-/g, '');
}
export const timetableUrl = (date: string): string => `/api/timetable?date=${date}`;

function index(tt: CompactTimetable): Day {
  const trips = tt.trips.map(expandTrip);
  const callsByStop = new Map<number, { trip: number; pos: number }[]>();
  const towards = new Map<number, Map<string, number>>();
  trips.forEach((trip, t) => {
    const dest = stopBaseName(tt.stops[trip.stops[trip.stops.length - 1]][1]);
    trip.stops.forEach((s, pos) => {
      let calls = callsByStop.get(s);
      if (!calls) callsByStop.set(s, (calls = []));
      calls.push({ trip: t, pos });
      if (pos === trip.stops.length - 1) return; // arrives and ends here: not a departure
      let m = towards.get(s);
      if (!m) towards.set(s, (m = new Map()));
      m.set(dest, (m.get(dest) ?? 0) + 1);
    });
  });
  return { date: tt.date, midnight: tt.midnight, stops: tt.stops, trips, callsByStop, towards };
}

export function loadDay(date: string): Promise<Day | undefined> {
  let day = days.get(date);
  if (!day) {
    day = fetch(timetableUrl(date))
      .then((res) => (res.ok ? (res.json() as Promise<CompactTimetable>) : undefined))
      .then((tt) => (tt ? index(tt) : undefined))
      .catch(() => undefined);
    days.set(date, day);
    void day.then((d) => d ?? days.delete(date)); // not available: try again next time
  }
  return day;
}

// Today's timetable (Orléans date). Trips running past midnight are part of the previous day's
// timetable, shifted by the server into today's.
export const today = (): Promise<Day | undefined> => loadDay(parisDate());

const modeOf = (line: string): 'tram' | 'bus' => LINES.get(line)?.mode ?? 'bus';

// Timeline of [unix seconds, metres] for a trip: arrive at each stop, wait at least MIN_DWELL, leave on time.
function frames(day: Day, trip: TimetableTrip): [number, number][] {
  const out: [number, number][] = [];
  const minDwell = MIN_DWELL_S[modeOf(trip.line)];
  const n = trip.stops.length;
  for (let i = 0; i < n; i++) {
    const dep = day.midnight + trip.dep[i];
    const arr = day.midnight + trip.arr[i];
    const last = out.length ? out[out.length - 1][0] : -Infinity;
    const arrive = Math.max(last + 1, i === n - 1 || i === 0 ? arr : Math.min(arr, dep - minDwell));
    out.push([arrive, trip.dist[i]]);
    if (i < n - 1) out.push([Math.max(dep, arrive), trip.dist[i]]);
  }
  return out;
}

// Vehicles running now according to the timetable, in the same shape as the live API.
export function scheduledVehicles(day: Day, nowMs = Date.now()): LiveVehicle[] {
  const now = nowMs / 1000 - day.midnight;
  const list: LiveVehicle[] = [];
  for (const trip of day.trips) {
    const n = trip.stops.length;
    // From a minute before leaving the first stop until it reaches the last one.
    if (now < trip.dep[0] - 60 || now > trip.arr[n - 1] + 30) continue;
    const line = SHAPES.get(trip.shapeId);
    if (!line) continue;
    const f = frames(day, trip);
    // Rough position for the square before the timeline takes over (the timeline sets the real one).
    let d = trip.dist[0];
    for (let i = 0; i < n; i++) if (day.midnight + trip.dep[i] <= nowMs / 1000) d = trip.dist[i];
    const [lon, lat] = pointAt(line, d);
    const l = LINES.get(trip.line);
    list.push({
      id: `tt:${trip.id}`,
      tripId: trip.id,
      shapeId: trip.shapeId,
      frames: f,
      nextStops: trip.stops.map((s, i) => ({ name: stopBaseName(day.stops[s][1]), dist: trip.dist[i] })),
      lat,
      lon,
      line: trip.line,
      mode: modeOf(trip.line),
      color: l?.color ?? '#888888',
      destination: stopBaseName(day.stops[trip.stops[n - 1]][1]),
    });
  }
  return list;
}

// Stop popup in timetable mode: same answer shape as GET /api/stops/:id/departures, from the timetable.
export function scheduledDepartures(day: Day, stopId: string, nowMs = Date.now()): StopDepartures | undefined {
  const at = day.stops.findIndex(([id]) => id === stopId);
  if (at < 0) return undefined;
  const base = stopBaseName(day.stops[at][1]);
  const here = { lat: day.stops[at][2], lon: day.stops[at][3] };
  const group = day.stops
    .map((s, i) => ({ i, s }))
    .filter(({ s }) => stopBaseName(s[1]) === base && distanceM({ lat: s[2], lon: s[3] }, here) <= STOP_GROUP_M);

  const now = nowMs / 1000 - day.midnight;
  const lines = new Map<string, StopDepartures['lines'][number]>();
  const sides: StopSide[] = [];
  for (const { i, s } of group) {
    const next: Departure[] = [];
    const sideLines = new Set<string>();
    for (const { trip: t, pos } of day.callsByStop.get(i) ?? []) {
      const trip = day.trips[t];
      const l = LINES.get(trip.line);
      lines.set(trip.line, { ref: trip.line, color: l?.color ?? '#888888', textColor: l?.textColor ?? '#ffffff', mode: modeOf(trip.line) });
      if (pos === trip.stops.length - 1) continue;
      sideLines.add(trip.line);
      const dep = trip.dep[pos];
      if (dep < now - 30 || dep > now + DEPARTURES_AHEAD_S) continue;
      const time = (day.midnight + dep) * 1000;
      next.push({
        tripId: trip.id,
        line: trip.line,
        color: l?.color ?? '#888888',
        textColor: l?.textColor ?? '#ffffff',
        mode: modeOf(trip.line),
        destination: stopBaseName(day.stops[trip.stops[trip.stops.length - 1]][1]),
        time,
        scheduled: time,
        realtime: false,
      });
    }
    next.sort((a, b) => a.time - b.time);
    sides.push({
      stopId: s[0],
      name: s[1],
      lat: s[2],
      lon: s[3],
      towards: [...(day.towards.get(i) ?? new Map<string, number>())].sort((a, b) => b[1] - a[1]).map(([d]) => d).filter(Boolean),
      lines: [...sideLines].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true })),
      departures: next.slice(0, DEPARTURES_MAX),
    });
  }
  sides.sort((a, b) => Number(b.towards.length > 0) - Number(a.towards.length > 0) || a.name.localeCompare(b.name, 'fr', { numeric: true }));
  return { stop: { id: stopId, name: base }, lines: [...lines.values()].sort(compareLines), sides, timetableReady: true };
}

// All stops of a trip from the timetable (ride-along panel in timetable mode or offline).
export function scheduledTrip(day: Day, tripId: string): TripDetails | undefined {
  const trip = day.trips.find((x) => x.id === tripId);
  if (!trip) return undefined;
  const last = trip.stops.length - 1;
  return {
    tripId,
    stops: trip.stops.map((s, i) => {
      const time = (day.midnight + (i === last ? trip.arr[i] : trip.dep[i])) * 1000;
      return { name: stopBaseName(day.stops[s][1]), dist: trip.dist[i], time, scheduled: time, realtime: false };
    }),
  };
}
