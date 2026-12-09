import { FEEDS, REALTIME_OFFSET_MIN } from '../shared/config.js';
import type { Departure, LiveVehicle, StopDepartures, StopSide, TripDetails, VehiclesResponse } from '../shared/live.js';
import { stopBaseName } from '../shared/stops.js';
import { decodeTripUpdates, decodeVehiclePositions, type TripUpdate, type VehiclePosition } from './gtfsrt.js';
import { loadGtfs, loadTimetable, parisNow, previousDate, stopGroup, type Gtfs, type Timetable } from './gtfs.js';
import { loadShapes, trackFor, tripStopDistances } from './tracks.js';
import { publishVehicles, viewerCount } from './broadcast.js';
import { timetableExport } from './export.js';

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
  let failing = false;
  const tick = async () => {
    try {
      await run();
      if (failing) console.log(`Live feed ${name}: back online`);
      failing = false;
      delay = everyMs;
      lastError = undefined;
    } catch (err) {
      failing = true;
      delay = Math.min(delay * 2, MAX_BACKOFF_MS);
      lastError = `${name}: ${(err as Error).message}`;
      publish();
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
      publish();
      warmTimetables();
      console.log(`Timetable ${date}: ${t.byStop.size} stops, ${t.destination.size} trips, ${Math.round((Date.now() - started) / 1000)} s`);
    })
    .catch((err) => console.error('Timetable not loaded:', err))
    .finally(() => (timetableLoading = undefined));
}

// routesFile: data/routes.geojson, the route lines the map draws (vehicles move along them).
let gtfsDirUsed = '';

// Compact timetable of a day (YYYYMMDD) for timetable mode: yesterday to 7 days ahead.
// Undefined when the date is outside that window or the GTFS has no service that day.
export async function timetableFor(date: string): Promise<{ gz: Buffer; bytes: number; trips: number } | undefined> {
  if (!gtfs || !/^\d{8}$/.test(date) || !gtfs.services.has(date)) return undefined;
  const today = parisNow().date;
  let d = today;
  const window = new Set([previousDate(today)]);
  for (let i = 0; i < 8; i++) {
    window.add(d);
    d = nextDate(d);
  }
  if (!window.has(date)) return undefined;
  return timetableExport(gtfsDirUsed, gtfs, date, timetable);
}

// Build the coming days' timetables in the background (one at a time), so "Save for offline" and
// timetable mode get them at once instead of waiting a few seconds each.
function warmTimetables(): void {
  let d = parisNow().date;
  const dates: string[] = [];
  for (let i = 0; i < 7; i++) {
    dates.push(d);
    d = nextDate(d);
  }
  void (async () => {
    for (const date of dates) await timetableFor(date).catch(() => undefined);
  })();
}

function nextDate(date: string): string {
  const t = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)) + 1));
  return t.toISOString().slice(0, 10).replace(/-/g, '');
}

export async function startLive(gtfsDir: string, routesFile: string): Promise<void> {
  gtfsDirUsed = gtfsDir;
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

  // Summary line every 10 minutes (in the terminal and the log file).
  setInterval(() => {
    const n = positions?.items.length ?? 0;
    const age = positions?.feedTime ? Math.round(Date.now() / 1000 - positions.feedTime) : undefined;
    console.log(`Live: ${n} vehicles in feed${age !== undefined ? ` (feed ${age} s old)` : ''}, ${tripUpdates.size} trip updates, timetable ${timetable?.date ?? 'not loaded'}, ${viewerCount()} viewers connected`);
  }, 10 * 60_000).unref();

  poll('vehicle-positions', POSITIONS_EVERY_MS, async () => {
    const feed = decodeVehiclePositions(await fetchFeed(FEEDS.vehiclePositions));
    positions = { fetchedAt: Date.now(), feedTime: feed.timestamp, items: feed.items };
    publish();
  });
  poll('trip-updates', TRIP_UPDATES_EVERY_MS, async () => {
    const feed = decodeTripUpdates(await fetchFeed(FEEDS.tripUpdates));
    const map = new Map<string, TripUpdate>();
    for (const tu of feed.items) map.set(tu.trip.tripId!, tu);
    tripUpdates = map;
    tripUpdatesAt = Date.now();
    publish();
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

// Rebuild the vehicles answer once and hand it to every viewer (broadcast.ts).
function publish(): void {
  publishVehicles(JSON.stringify(vehicles()));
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
  // No timestamps of our own here: identical data must give identical JSON (see broadcast.ts).
  return { feedTime: positions?.feedTime, error: lastError, vehicles: list };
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
      const realtime = rt.time !== undefined || rt.delay !== undefined;
      const timeMs = (rt.time ? rt.time * 1000 : scheduledMs + (rt.delay ?? 0) * 1000) + (realtime ? REALTIME_OFFSET_MIN * 60_000 : 0);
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
        realtime,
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

// All stops of a trip with their expected times, for the ride-along panel.
export function tripDetails(tripId: string): TripDetails | undefined {
  const stops = timetable?.byTrip.get(tripId);
  if (!gtfs || !stops?.length) return undefined;
  const dists = tripStopDistances(gtfs, tripId, stops);
  const midnightMs = parisNow().midnightMs;
  const tu = tripUpdates.get(tripId);
  return {
    tripId,
    stops: stops.map((s, i) => {
      const last = i === stops.length - 1;
      const scheduled = midnightMs + (last ? s.arr : s.dep) * 1000;
      const rt = realtimeAt(tu, s.stopId);
      const realtime = rt.time !== undefined || rt.delay !== undefined;
      // Same +REALTIME_OFFSET_MIN as the stop departures, so both show the same times.
      const time = (rt.time !== undefined ? rt.time * 1000 : scheduled + (rt.delay ?? 0) * 1000) + (realtime ? REALTIME_OFFSET_MIN * 60_000 : 0);
      return { name: stopBaseName(gtfs!.stops.get(s.stopId)?.name ?? ''), dist: Math.round(dists?.[i] ?? 0), time, scheduled, realtime };
    }),
  };
}
