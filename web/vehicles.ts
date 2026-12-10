import type { GeoJSONSource, Map as MapboxMap } from 'mapbox-gl';
import { MAX_PITCH } from '../shared/config';
import { LABEL_FONT } from './basemapchoice';
import type { LiveVehicle, VehiclesMessage, VehiclesResponse } from '../shared/live';
import { applyLineFilter, VEHICLES_LAYER } from './filter';
import { distAtTime, KX, KY, pointAt } from '../shared/geo';
import { LINES, SHAPES } from './network';
import { addVehicles3d, type Vehicle3dState } from './vehicles3d';
import { announceOpen } from './layout';
import { dataMode, hasInternet, modeReason, onModeChange, setLiveDown } from './mode';
import { scheduledVehicles, today } from './timetable';
import { closeRidePanel, openRidePanel, refreshRideTrip, updateRidePanel } from './ridepanel';
import { t as tr } from './i18n';
import { trackFeature } from './stats';

// Live vehicles from GET /api/vehicles: big squares with the line number inside. Trams in their line
// colour (A red, B violet) with a white edge, buses yellow. Each vehicle moves along its route line
// following the server's timeline (GPS position, then arrive / wait / leave at its next stops).
// Vehicles the server could not match to a route glide in a straight line between GPS positions.

const POLL_MS = 20_000; // fallback only (the live connection normally pushes updates)
const FRAME_MS = 100; // redraw rate while squares are moving
// A square takes about as long to reach its new position as the feed took to send it (clamped).
const MIN_GLIDE_MS = 5_000;
const MAX_GLIDE_MS = 60_000;

const SQUARE_PX = 34;
const BUS_COLOR = '#facc15';

type Track = {
  vehicle: LiveVehicle;
  pos?: [number, number]; // where it was last drawn
  heading?: number; // degrees, direction of travel there
  // Matched to its route: drawn at `shown` metres along the route line, following the server's timeline.
  shown?: number;
  // Not matched (no trip or route line): straight glide between GPS positions.
  from: [number, number];
  to: [number, number];
  start: number;
  duration: number;
  changedAt: number; // when the feed last gave a new position
};

const tracks = new Map<string, Track>();
let dirty = true; // vehicles added or removed since the last redraw
let lastResponse: VehiclesResponse | undefined;
const listeners: ((r: VehiclesResponse) => void)[] = [];

export const onVehicles = (fn: (r: VehiclesResponse) => void): void => void listeners.push(fn);
export const vehicleById = (id: string): LiveVehicle | undefined => tracks.get(id)?.vehicle;
export const vehiclesOnLine = (ref: string): number => [...tracks.values()].filter((t) => t.vehicle.line === ref).length;

function squareImage(color: string, edge = '#0b0d12'): ImageData {
  const ratio = 2; // drawn at 2x for sharp edges on retina screens
  const size = SQUARE_PX * ratio;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const border = 3 * ratio;
  ctx.fillStyle = edge;
  ctx.beginPath();
  ctx.roundRect(0, 0, size, size, 6 * ratio);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(border, border, size - 2 * border, size - 2 * border, 4 * ratio);
  ctx.fill();
  return ctx.getImageData(0, 0, size, size);
}

// The server's clock: timelines are in server time.
let clockOffsetMs = 0;
let lastFrameAt = performance.now();
const BACKWARDS_TOLERANCE_M = 80; // small step back after a new GPS position: wait instead of reversing
const JUMP_M = 400; // further than this from where it should be: jump there

function glide(t: Track, now: number): [number, number] {
  const k = Math.min(1, (now - t.start) / t.duration);
  return [t.from[0] + (t.to[0] - t.from[0]) * k, t.from[1] + (t.to[1] - t.from[1]) * k];
}

// Where to draw a vehicle now. On its route: the timeline position (it slows down into stops and
// waits there), reached smoothly when a new timeline arrives, never moving backwards for small corrections.
function position(t: Track, now: number, dtS: number): [number, number] {
  const v = t.vehicle;
  const line = v.shapeId ? SHAPES.get(v.shapeId) : undefined;
  if (!line || !v.frames?.length) {
    t.heading = v.bearing;
    return (t.pos = glide(t, now));
  }
  const target = distAtTime(v.frames, (Date.now() + clockOffsetMs) / 1000);
  if (t.shown === undefined || Math.abs(target - t.shown) > JUMP_M) t.shown = target;
  else if (target < t.shown && t.shown - target < BACKWARDS_TOLERANCE_M) {
    // hold: the timeline will catch up
  } else t.shown += (target - t.shown) * Math.min(1, dtS * 3);
  const p = pointAt(line, t.shown);
  const ahead = pointAt(line, Math.min(line.length, t.shown + 25));
  const behind = pointAt(line, Math.max(0, t.shown - 25));
  t.heading = bearingDeg(behind, ahead);
  return (t.pos = p);
}

// Vehicles on their route are drawn as 3D models when zoomed in (vehicles3d.ts); their square fades out.
const has3d = (t: Track): boolean => !!t.vehicle.frames && t.shown !== undefined && SHAPES.has(t.vehicle.shapeId ?? '');

function vehicles3dState(): Vehicle3dState[] {
  const list: Vehicle3dState[] = [];
  for (const t of tracks.values()) {
    if (!has3d(t)) continue;
    list.push({ id: t.vehicle.id, line: t.vehicle.line, mode: t.vehicle.mode, line3d: SHAPES.get(t.vehicle.shapeId!)!, dist: t.shown! });
  }
  return list;
}

function bearingDeg(a: [number, number], b: [number, number]): number {
  return (Math.atan2((b[0] - a[0]) * KX, (b[1] - a[1]) * KY) * 180) / Math.PI;
}

function toGeoJSON(now: number) {
  const dtS = Math.min(1, (now - lastFrameAt) / 1000);
  lastFrameAt = now;
  return {
    type: 'FeatureCollection' as const,
    features: [...tracks.values()].map((t) => ({
      type: 'Feature' as const,
      properties: { id: t.vehicle.id, line: t.vehicle.line, mode: t.vehicle.mode, m: has3d(t) },
      geometry: { type: 'Point' as const, coordinates: position(t, now, dtS) },
    })),
  };
}

function update(r: VehiclesResponse): void {
  const now = performance.now();
  if (r.now) clockOffsetMs = r.now - Date.now();
  const seen = new Set<string>();
  for (const v of r.vehicles) {
    seen.add(v.id);
    const to: [number, number] = [v.lon, v.lat];
    const t = tracks.get(v.id);
    if (!t) {
      tracks.set(v.id, { vehicle: v, from: to, to, start: now, duration: 1, changedAt: now });
      continue;
    }
    if (t.vehicle.shapeId !== v.shapeId) t.shown = undefined; // new trip or route
    t.vehicle = v;
    if (to[0] === t.to[0] && to[1] === t.to[1]) continue;
    t.from = glide(t, now);
    t.to = to;
    t.duration = Math.min(MAX_GLIDE_MS, Math.max(MIN_GLIDE_MS, now - t.changedAt));
    t.start = now;
    t.changedAt = now;
  }
  for (const id of tracks.keys()) if (!seen.has(id)) tracks.delete(id);
  dirty = true;
}

export function addVehicles(map: MapboxMap): void {
  // One square per tram line, in the line colour (white edge so dark colours stand out on the night map).
  for (const l of LINES.values()) {
    if (l.mode === 'tram') map.addImage(`vehicle-${l.ref}`, squareImage(l.color, '#ffffff'), { pixelRatio: 2 });
  }
  map.addImage('vehicle-bus', squareImage(BUS_COLOR), { pixelRatio: 2 });
  map.addSource('tao-vehicles', { type: 'geojson', data: toGeoJSON(performance.now()) });
  map.addLayer({
    id: VEHICLES_LAYER,
    type: 'symbol',
    source: 'tao-vehicles',
    layout: {
      'icon-image': ['case', ['==', ['get', 'mode'], 'tram'], ['concat', 'vehicle-', ['get', 'line']], 'vehicle-bus'],
      'icon-size': ['interpolate', ['linear'], ['zoom'], 11, 0.55, 15, 1],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'text-field': ['get', 'line'],
      'text-font': LABEL_FONT,
      'text-size': ['interpolate', ['linear'], ['zoom'], 11, 9, 15, 15],
      'text-allow-overlap': true,
      'text-ignore-placement': true,
      // Trams drawn above buses where they overlap.
      'symbol-sort-key': ['match', ['get', 'mode'], 'tram', 1, 0],
    },
    paint: {
      'text-color': ['case', ['==', ['get', 'mode'], 'tram'], '#ffffff', '#0b0d12'],
      // Squares of vehicles shown in 3D fade out when zooming in (they stay clickable).
      'icon-opacity': ['interpolate', ['linear'], ['zoom'], 15, 1, 16, ['case', ['get', 'm'], 0, 1]],
      'text-opacity': ['interpolate', ['linear'], ['zoom'], 15, 1, 16, ['case', ['get', 'm'], 0, 1]],
    },
  });
  applyLineFilter(map);
  const draw3d = addVehicles3d(map);

  const source = map.getSource('tao-vehicles') as GeoJSONSource;
  let lastFrame = 0;
  const frame = (now: number) => {
    // Every screen frame while riding (smooth camera), else 10 times a second.
    if (ride || now - lastFrame >= FRAME_MS) {
      const dtS = Math.min(1, (now - lastFrame) / 1000);
      lastFrame = now;
      // Vehicles on their route move continuously along their timeline; others only while gliding.
      const moving = [...tracks.values()].some((t) => t.vehicle.frames || now - t.start < t.duration);
      if (moving || dirty) {
        source.setData(toGeoJSON(now));
        draw3d(vehicles3dState());
      }
      dirty = moving; // one last redraw after the squares stop, so they sit exactly on their positions
      if (ride) rideCamera(map, dtS);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  const receive = (r: VehiclesResponse) => {
    lastResponse = r;
    update(r);
    for (const fn of listeners) fn(r);
  };
  const showError = (message: string) => {
    lastResponse = { ...lastResponse, error: message, vehicles: lastResponse?.vehicles ?? [] };
    for (const fn of listeners) fn(lastResponse);
  };

  // ---------- Live data ----------
  // The server pushes each update over one connection per open map (no repeated requests); the browser
  // reconnects by itself if it drops. Without EventSource support: ask every POLL_MS instead (an
  // unchanged answer comes back as a body-less 304).
  let stream: EventSource | undefined;
  let polling: ReturnType<typeof setInterval> | undefined;
  let downTimer: ReturnType<typeof setTimeout> | undefined;
  const LIVE_DOWN_AFTER_MS = 45_000; // live connection down this long: show the timetable meanwhile

  const liveData = (r: VehiclesResponse) => {
    clearTimeout(downTimer);
    downTimer = undefined;
    setLiveDown(false);
    if (dataMode() === 'live') receive({ ...r, source: 'live' });
  };
  const liveTrouble = (message: string) => {
    if (dataMode() === 'live') showError(message);
    downTimer ??= setTimeout(() => setLiveDown(true), LIVE_DOWN_AFTER_MS);
  };
  const poll = async () => {
    try {
      const res = await fetch('/api/vehicles', { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      liveData({ ...((await res.json()) as VehiclesResponse), now: Number(res.headers.get('X-Server-Time')) || undefined });
    } catch (err) {
      liveTrouble(`server: ${(err as Error).message}`);
    }
  };
  const openLive = () => {
    if (stream || polling) return;
    if (typeof EventSource === 'undefined') {
      void poll();
      polling = setInterval(() => void poll(), POLL_MS);
      return;
    }
    stream = new EventSource('/api/vehicles/stream');
    stream.addEventListener('vehicles', (e) => {
      const msg = JSON.parse((e as MessageEvent<string>).data) as VehiclesMessage;
      liveData({ ...msg.data, now: msg.now });
    });
    stream.addEventListener('error', () => {
      if (stream?.readyState === EventSource.CLOSED) {
        // The browser gave up reconnecting: fall back to asking.
        stream = undefined;
        void poll();
        polling = setInterval(() => void poll(), POLL_MS);
      }
      liveTrouble('server: reconnecting…');
    });
  };
  const closeLive = () => {
    stream?.close();
    stream = undefined;
    clearInterval(polling);
    polling = undefined;
    clearTimeout(downTimer);
    downTimer = undefined;
  };

  // ---------- Timetable data ----------
  let timetableTimer: ReturnType<typeof setInterval> | undefined;
  const TIMETABLE_REFRESH_MS = 15_000; // new trips start, finished ones leave
  const showTimetable = async () => {
    const day = await today();
    if (dataMode() !== 'timetable') return;
    if (!day) return showError(hasInternet() ? 'timetable unavailable' : 'no internet and no saved timetable');
    receive({ source: 'timetable', now: Date.now(), vehicles: scheduledVehicles(day) });
  };

  // ---------- Switching ----------
  const apply = () => {
    if (dataMode() === 'live') {
      clearInterval(timetableTimer);
      timetableTimer = undefined;
      openLive();
      if (lastResponse?.source === 'live') receive(lastResponse); // show the last live data at once
      return;
    }
    // Timetable chosen or no internet: stop the live connection. Live connection down: keep it trying
    // in the background, so live data comes back by itself.
    if (modeReason() !== 'live-down') closeLive();
    if (!timetableTimer) {
      void showTimetable();
      timetableTimer = setInterval(() => void showTimetable(), TIMETABLE_REFRESH_MS);
    }
  };
  onModeChange(apply);
  apply();

  // Riding stops when you drag or rotate the map (zooming with the wheel, pinch or + / - keeps riding).
  map.on('movestart', (e) => {
    if (!ride || !e.originalEvent || e.originalEvent instanceof WheelEvent) return;
    // + / - buttons (and the other map buttons): their click comes with the move.
    if ((e.originalEvent.target as Element | null)?.closest?.('.mapboxgl-ctrl')) return;
    if (typeof TouchEvent !== 'undefined' && e.originalEvent instanceof TouchEvent && e.originalEvent.touches.length > 1) return;
    stopRide();
  });
  document.getElementById('ride-stop')?.addEventListener('click', () => stopRide());
  // The arrow hides the details (keeps riding); tap it again to show them.
  document.getElementById('ride-min')?.addEventListener('click', (e) => {
    const panel = document.getElementById('ride-bar');
    const btn = e.currentTarget as HTMLButtonElement;
    const min = !panel?.classList.contains('min');
    panel?.classList.toggle('min', min);
    btn.textContent = min ? '▴' : '▾';
    btn.setAttribute('aria-expanded', String(!min));
    btn.title = tr(min ? 'ride.show' : 'ride.hide');
    btn.setAttribute('aria-label', btn.title);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ride) stopRide();
  });
  mapRef = map;
}

// ---------- Ride along: the camera sits just behind a vehicle and follows it ----------

const RIDE_PITCH = Math.min(74, MAX_PITCH);
const RIDE_ZOOM = 18.3;
const TRIP_REFRESH_MS = 30_000; // reload the trip's stop times while riding (TAO updates them)
type Ride = { id: string; heading?: number; barAt: number; tripAt: number; padding: ReturnType<MapboxMap['getPadding']> };
let ride: Ride | undefined;
let mapRef: MapboxMap | undefined;
const rideListeners: ((riding: boolean) => void)[] = [];
export const onRideChange = (fn: (riding: boolean) => void): void => void rideListeners.push(fn);

export function startRide(id: string): void {
  const map = mapRef;
  if (!map || !tracks.has(id)) return;
  if (!ride) {
    ride = { id, barAt: 0, tripAt: performance.now(), padding: map.getPadding() };
    trackFeature('ride');
    map.jumpTo({ zoom: Math.max(map.getZoom(), RIDE_ZOOM) }); // then the zoom is yours (wheel / pinch)
  } else ride = { ...ride, id, heading: undefined, tripAt: performance.now() };
  document.getElementById('ride-bar')?.removeAttribute('hidden');
  openRidePanel(tracks.get(id)!.vehicle);
  placeRideCamera();
  announceOpen('ride'); // small screens: fold the guide and line filter out of the way
  for (const fn of rideListeners) fn(true);
}

export function stopRide(): void {
  if (!ride || !mapRef) return;
  mapRef.setPadding(ride.padding);
  ride = undefined;
  panelObserver?.disconnect();
  closeRidePanel();
  document.getElementById('ride-bar')?.setAttribute('hidden', '');
  for (const fn of rideListeners) fn(false);
}

// Look-at point low in the free part of the screen: the vehicle sits in its lower part, the road ahead
// fills the view. On phones the ride panel covers the bottom, so the free part ends above it.
let panelObserver: ResizeObserver | undefined;
function placeRideCamera(): void {
  const map = mapRef;
  const panel = document.getElementById('ride-bar');
  if (!map || !panel || !ride) return;
  const apply = () => {
    if (!ride) return;
    const h = map.getContainer().clientHeight;
    const r = panel.getBoundingClientRect();
    const fullWidth = r.width > map.getContainer().clientWidth * 0.8; // bottom sheet (phones)
    const bottom = fullWidth ? Math.max(0, Math.round(h - r.top)) : 0;
    map.setPadding({ top: Math.round((h - bottom) * 0.45), bottom, left: 0, right: 0 });
  };
  apply();
  panelObserver?.disconnect();
  panelObserver = new ResizeObserver(apply);
  panelObserver.observe(panel);
}

function rideCamera(map: MapboxMap, dtS: number): void {
  const t = ride && tracks.get(ride.id);
  if (!ride || !t?.pos) {
    // Vehicle left the feed (end of its trip): stop riding.
    if (ride && !t) stopRide();
    return;
  }
  if (t.heading !== undefined) {
    if (ride.heading === undefined) ride.heading = t.heading;
    // Turn smoothly, the short way round.
    const diff = ((t.heading - ride.heading + 540) % 360) - 180;
    ride.heading += diff * Math.min(1, dtS * 2);
  }
  // Look at a point just ahead of the 3D vehicle's nose (tram ~41 m, bus 12 m), so it fills the lower view.
  const centre = has3d(t) ? pointAt(SHAPES.get(t.vehicle.shapeId!)!, t.shown! + (t.vehicle.mode === 'tram' ? 26 : 12)) : t.pos;
  // While you zoom (wheel, pinch, + / - buttons), let Mapbox finish its zoom animation: moving the camera
  // in the same frame would cancel it. The camera catches up with the vehicle right after.
  if (!map.isZooming()) {
    map.jumpTo({ center: centre, bearing: ride.heading ?? map.getBearing(), pitch: RIDE_PITCH }, { rideCamera: true });
  }

  // Ride panel, twice a second; the trip's stop times are reloaded every TRIP_REFRESH_MS.
  const nowMs = performance.now();
  if (nowMs - ride.barAt < 500) return;
  ride.barAt = nowMs;
  if (nowMs - ride.tripAt > TRIP_REFRESH_MS) {
    ride.tripAt = nowMs;
    refreshRideTrip(t.vehicle);
  }
  updateRidePanel(t.vehicle, t.shown);
}
