import { FEEDS } from '../shared/config.js';
import type { Departure, LiveVehicle, StopDepartures, StopSide, VehiclesResponse } from '../shared/live.js';
import { stopBaseName } from '../shared/stops.js';
import { decodeTripUpdates, decodeVehiclePositions, type TripUpdate, type VehiclePosition } from './gtfsrt.js';
import { loadGtfs, loadTimetable, parisNow, stopGroup, type Gtfs, type Timetable } from './gtfs.js';
import { loadShapes, trackFor } from './tracks.js';

// Live TAO data: polls the GTFS-RT feeds, keeps the latest copy in memory and answers the API.
// The browser never calls the feeds (they send no CORS header) and many viewers cost one poll.

const POSITIONS_EVERY_MS = 20_000;
const TRIP_UPDATES_EVERY_MS = 60_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 15_000;
const DEPARTURES_AHEAD_S = 3 * 3600;
const DEPARTURES_MAX = 8;
// The feed keeps some vehicles whose last GPS fix is old (parked, out of service): hide them.
const STALE_S = 10 * 60;

let gtfs: Gtfs | undefined;
let timetable: Timetable | undefined;
let timetableLoading: Promise<void> | undefined;
let positions: { fetchedAt: number; feedTime?: number; items: VehiclePosition[] } | undefined;
let tripUpdates = new Map<string, TripUpdate>();
let tripUpdatesAt: number | undefined;
let lastError: string | undefined;

async function fetchFeed(url: string): Promise<Buffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// Poll forever; on failure wait longer each time (up to 5 min), back to normal after a success.
function poll(name: string, everyMs: number, run: () => Promise<void>): void {
  let delay = everyMs;
  const tick = async () => {
    try {
      await run();
      delay = everyMs;
      lastError = undefined;
    } catch (err) {
      delay = Math.min(delay * 2, MAX_BACKOFF_MS);
      lastError = `${name}: ${(err as Error).message}`;
      console.error(`Live feed ${lastError} (retry in ${Math.round(delay / 1000)} s)`);
    }
    setTimeout(tick, delay).unref();
  };
  void tick();
}

function ensureTimetable(gtfsDir: string): void {
  if (!gtfs || timetableLoading) return;
  const { date } = parisNow();
  if (timetable?.date === date) return;
  const started = Date.now();
  timetableLoading = loadTimetable(gtfsDir, gtfs, date)
    .then((t) => {
      timetable = t;
      console.log(`Timetable ${date}: ${t.byStop.size} stops, ${t.destination.size} trips, ${Math.round((Date.now() - started) / 1000)} s`);
    })
    .catch((err) => console.error('Timetable not loaded:', err))
    .finally(() => (timetableLoading = undefined));
}

// routesFile: data/routes.geojson, the route lines the map draws (vehicles move along them).
export async function startLive(gtfsDir: string, routesFile: string): Promise<void> {
  try {
    loadShapes(routesFile);
  } catch (err) {
    console.error(`Route lines not loaded from ${routesFile} (vehicles will jump between GPS positions):`, err);
  }
  try {
    gtfs = await loadGtfs(gtfsDir);
    console.log(`GTFS: ${gtfs.routes.size} lines, ${gtfs.trips.size} trips, ${gtfs.stops.size} stops`);
  } catch (err) {
    console.error(`GTFS not loaded from ${gtfsDir}:`, err);
  }
  ensureTimetable(gtfsDir);
  setInterval(() => ensureTimetable(gtfsDir), 60_000).unref();

  poll('vehicle-positions', POSITIONS_EVERY_MS, async () => {
    const feed = decodeVehiclePositions(await fetchFeed(FEEDS.vehiclePositions));
    positions = { fetchedAt: Date.now(), feedTime: feed.timestamp, items: feed.items };
  });
  poll('trip-updates', TRIP_UPDATES_EVERY_MS, async () => {
    const feed = decodeTripUpdates(await fetchFeed(FEEDS.tripUpdates));
    const map = new Map<string, TripUpdate>();
    for (const tu of feed.items) map.set(tu.trip.tripId!, tu);
    tripUpdates = map;
    tripUpdatesAt = Date.now();
  });
}

function routeOf(tripId?: string, routeId?: string) {
  const id = routeId ?? (tripId ? gtfs?.trips.get(tripId)?.routeId : undefined);
  return id ? gtfs?.routes.get(id) : undefined;
}

// Real-time info for a trip at a stop: the update for that stop, else the trip-level delay.
// Matched by stop_id: this feed numbers stop_sequence from 1 where the GTFS numbers from 0.
function realtimeAt(tu: TripUpdate | undefined, stopId: string): { delay?: number; time?: number; skipped?: boolean } {
  if (!tu) return {};
  const u = tu.stops.find((x) => x.stopId === stopId);
  if (u) return { skipped: u.skipped, time: u.departureTime ?? u.arrivalTime, delay: u.departureDelay ?? u.arrivalDelay };
  return { delay: tu.delay };
}

// Delay of a running trip: the trip-level delay if given, else the delay at its next stop.
// This feed often gives only the expected time, so the delay is that time minus the timetable.
function currentDelay(tu: TripUpdate | undefined, nowS: number): number | undefined {
  if (!tu) return undefined;
  if (tu.delay !== undefined) return tu.delay;
  for (const u of tu.stops) {
    const time = u.departureTime ?? u.arrivalTime;
    if (time === undefined || time < nowS) continue;
    const delay = u.departureDelay ?? u.arrivalDelay;
    if (delay !== undefined) return delay;
    const call = u.stopId
      ? timetable?.byStop.get(u.stopId)?.find((c) => c.tripId === tu.trip.tripId)
      : undefined;
    if (call) return time - (parisNow().midnightMs / 1000 + call.dep);
  }
  return undefined;
}

export function vehicles(): VehiclesResponse {
  const list: LiveVehicle[] = [];
  const nowS = Date.now() / 1000;
  const midnightS = parisNow().midnightMs / 1000;
  for (const v of positions?.items ?? []) {
    if (v.timestamp && nowS - v.timestamp > STALE_S) continue;
    const route = routeOf(v.trip.tripId, v.trip.routeId);
    const tu = v.trip.tripId ? tripUpdates.get(v.trip.tripId) : undefined;
    const delay = currentDelay(tu, nowS);
    const track = gtfs ? trackFor(v, gtfs, timetable, tu, route?.mode ?? 'bus', delay, midnightS, nowS) : undefined;
    list.push({
      tripId: v.trip.tripId,
      shapeId: track?.shapeId,
      frames: track?.frames,
      nextStops: track?.nextStops.map((x) => ({ name: stopBaseName(x.name), dist: x.dist })),
      id: v.vehicleId ?? v.entityId,
      lat: v.lat,
      lon: v.lon,
      bearing: v.bearing,
      speed: v.speed,
      line: route?.ref ?? '?',
      mode: route?.mode ?? 'bus',
      color: route?.color ?? '#888888',
      destination: v.trip.tripId ? stopBaseName(timetable?.destination.get(v.trip.tripId) ?? '') || undefined : undefined,
      delay,
      timestamp: v.timestamp,
    });
  }
  return { now: Date.now(), fetchedAt: positions?.fetchedAt, feedTime: positions?.feedTime, error: lastError, vehicles: list };
}

export function departures(stopId: string): StopDepartures | undefined {
  if (!gtfs) return undefined;
  const group = stopGroup(gtfs, stopId);
  if (!group.length) return undefined;
  const now = parisNow();
  const lines = new Map<string, { ref: string; color: string; textColor: string; mode: 'tram' | 'bus' }>();
  const sides: StopSide[] = [];

  for (const stop of group) {
    const next: Departure[] = [];
    const towards = new Map<string, number>();
    const sideLines = new Set<string>();
    for (const call of timetable?.byStop.get(stop.id) ?? []) {
      const route = routeOf(call.tripId);
      if (!route) continue;
      lines.set(route.ref, { ref: route.ref, color: route.color, textColor: route.textColor, mode: route.mode });
      if (call.last) continue; // arrives here and ends: not a departure
      sideLines.add(route.ref);
      const destination = stopBaseName(timetable?.destination.get(call.tripId) ?? '');
      towards.set(destination, (towards.get(destination) ?? 0) + 1);
      if (call.dep < now.secs - 15 * 60 || call.dep > now.secs + DEPARTURES_AHEAD_S) continue;
      const rt = realtimeAt(tripUpdates.get(call.tripId), stop.id);
      if (rt.skipped) continue;
      const scheduledMs = now.midnightMs + call.dep * 1000;
      const timeMs = rt.time ? rt.time * 1000 : scheduledMs + (rt.delay ?? 0) * 1000;
      if (timeMs < Date.now() - 30_000) continue;
      next.push({
        tripId: call.tripId,
        line: route.ref,
        color: route.color,
        textColor: route.textColor,
        mode: route.mode,
        destination,
        time: timeMs,
        scheduled: scheduledMs,
        realtime: rt.time !== undefined || rt.delay !== undefined,
      });
    }
    next.sort((a, b) => a.time - b.time);
    sides.push({
      stopId: stop.id,
      name: stop.name,
      lat: stop.lat,
      lon: stop.lon,
      towards: [...towards].sort((a, b) => b[1] - a[1]).map(([d]) => d).filter(Boolean),
      lines: [...sideLines].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true })),
      departures: next.slice(0, DEPARTURES_MAX),
    });
  }
  // Sides with service first; a side where every trip ends (arrival only) has nothing to board.
  sides.sort((a, b) => Number(b.towards.length > 0) - Number(a.towards.length > 0) || a.name.localeCompare(b.name, 'fr', { numeric: true }));
  return {
    stop: { id: stopId, name: stopBaseName(group[0].name) },
    lines: [...lines.values()].sort((a, b) => (a.mode === b.mode ? a.ref.localeCompare(b.ref, 'fr', { numeric: true }) : a.mode === 'tram' ? -1 : 1)),
    sides,
    timetableReady: timetable !== undefined,
    realtimeAt: tripUpdatesAt,
  };
}
