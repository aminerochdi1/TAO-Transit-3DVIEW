import fs from 'node:fs';
import { distAtTime, polyline, project, type Polyline } from '../shared/geo.js';
import type { Gtfs, Timetable, TripStop } from './gtfs.js';
import type { TripUpdate, VehiclePosition } from './gtfsrt.js';

// Where each vehicle is along its route, and where it will be in the next minutes.
// GPS positions come about once a minute, so between them the browser moves the vehicle along its
// route line using a timeline of [time, distance] keyframes built here:
//   - start: the GPS position snapped onto the trip's route line,
//   - then for each next stop: arrive, wait, leave, at TAO's expected times (else timetable + delay).
// Distances are metres along the line of data/routes.geojson (the same line the map draws).

const AT_STOP_M = 20; // closer than this to a stop = at the stop
const MAX_OFF_ROUTE_M = 120; // GPS further than this from the route line: do not snap
const MIN_DWELL_S = { tram: 20, bus: 12 }; // the feed often gives arrival = departure; vehicles still stop
const MAX_SPEED = { tram: 16, bus: 14 }; // m/s, keeps the timeline physically possible when TAO is late
const STOPS_AHEAD = 4;

const shapes = new Map<string, Polyline>();
// Distance of each stop along the line, per trip pattern (same shape + same stops).
const stopDistCache = new Map<string, number[]>();

export function loadShapes(routesFile: string): void {
  const routes = JSON.parse(fs.readFileSync(routesFile, 'utf8')) as {
    features: { properties: { shape_id: string }; geometry: { coordinates: [number, number][] } }[];
  };
  shapes.clear();
  stopDistCache.clear();
  for (const f of routes.features) shapes.set(f.properties.shape_id, polyline(f.geometry.coordinates));
}

function stopDistances(gtfs: Gtfs, shapeId: string, line: Polyline, stops: TripStop[]): number[] {
  const key = `${shapeId}|${stops.map((s) => s.stopId).join(',')}`;
  let dists = stopDistCache.get(key);
  if (!dists) {
    dists = [];
    let from = 0;
    for (const s of stops) {
      const stop = gtfs.stops.get(s.stopId);
      // Stops come in route order: search each one only after the previous (loops, out-and-back roads).
      const d = stop ? project(line, stop.lon, stop.lat, from).dist : from;
      dists.push(d);
      from = d;
    }
    stopDistCache.set(key, dists);
  }
  return dists;
}

// nextStops: the stops covered by the timeline, with their distance along the line (for "next stop" display).
// Distance of each of a trip's stops along its route line (metres), or undefined if its line is unknown.
export function tripStopDistances(gtfs: Gtfs, tripId: string, stops: TripStop[]): number[] | undefined {
  const trip = gtfs.trips.get(tripId);
  const line = trip ? shapes.get(trip.shapeId) : undefined;
  return trip && line ? stopDistances(gtfs, trip.shapeId, line, stops) : undefined;
}

export type Track = { shapeId: string; frames: [number, number][]; nextStops: { name: string; dist: number }[] };

export function trackFor(
  v: VehiclePosition,
  gtfs: Gtfs,
  timetable: Timetable | undefined,
  tu: TripUpdate | undefined,
  mode: 'tram' | 'bus',
  delay: number | undefined,
  midnightS: number,
  nowS: number,
): Track | undefined {
  const tripId = v.trip.tripId;
  const trip = tripId ? gtfs.trips.get(tripId) : undefined;
  const line = trip ? shapes.get(trip.shapeId) : undefined;
  const stops = tripId ? timetable?.byTrip.get(tripId) : undefined;
  if (!trip || !line || !stops?.length) return undefined;

  const dists = stopDistances(gtfs, trip.shapeId, line, stops);
  const snap = project(line, v.lon, v.lat);
  if (snap.off > MAX_OFF_ROUTE_M) return undefined;

  // Expected arrival/departure at each stop (epoch seconds): TAO's prediction for that stop if any,
  // else the timetable shifted by the trip's current delay.
  const expected = (i: number): { arr: number; dep: number } => {
    const s = stops[i];
    const u = tu?.stops.find((x) => x.stopId === s.stopId);
    const shift = delay ?? 0;
    const arr = u?.arrivalTime ?? (u?.arrivalDelay !== undefined ? midnightS + s.arr + u.arrivalDelay : undefined) ?? midnightS + s.arr + shift;
    const dep = u?.departureTime ?? (u?.departureDelay !== undefined ? midnightS + s.dep + u.departureDelay : undefined) ?? midnightS + s.dep + shift;
    return { arr, dep: Math.max(arr, dep) };
  };

  const fixT = Math.min(v.timestamp ?? nowS, nowS);
  const frames: [number, number][] = [[fixT, snap.dist]];
  const minDwell = MIN_DWELL_S[mode];
  const maxSpeed = MAX_SPEED[mode];

  let i = dists.findIndex((d) => d > snap.dist - AT_STOP_M);
  if (i < 0) return { shapeId: trip.shapeId, frames, nextStops: [] }; // past the last stop: stay where it is
  const nextStops: { name: string; dist: number }[] = [];
  // Timeline to the end of the trip, so the vehicle keeps moving on schedule (plus its delay) when TAO
  // sends no fresh position for a while. Only the first STOPS_AHEAD stops are listed as next stops.
  for (let n = 0; i < stops.length; i++, n++) {
    const d = Math.max(dists[i], frames[frames.length - 1][1]);
    if (n < STOPS_AHEAD) nextStops.push({ name: gtfs.stops.get(stops[i].stopId)?.name ?? '', dist: Math.round(d) });
    const { arr, dep } = expected(i);
    const [lastT, lastD] = frames[frames.length - 1];
    const travel = (d - lastD) / maxSpeed;
    const isLast = i === stops.length - 1;
    // Arrive early enough to wait at least minDwell before the expected departure, but never faster than maxSpeed.
    const arrive = Math.max(lastT + travel, isLast ? arr : Math.min(arr, dep - minDwell));
    frames.push([arrive, d]);
    if (isLast) break;
    frames.push([Math.max(dep, arrive + minDwell), d]);
  }
  return { shapeId: trip.shapeId, frames: frames.map(([t, d]) => [Math.round(t * 10) / 10, Math.round(d)]), nextStops };
}

// Exported for tests: where the timeline puts the vehicle at time t.
export const trackDistAt = (track: Track, t: number): number => distAtTime(track.frames, t);
