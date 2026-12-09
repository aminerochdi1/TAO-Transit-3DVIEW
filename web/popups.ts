import { Popup, type GeoJSONFeature, type Map as MapboxMap, type PointLike } from 'mapbox-gl';
import type { StopDepartures, StopSide } from '../shared/live';
import { REALTIME_OFFSET_MIN } from '../shared/config';
import { showOnlyLine, VEHICLES_LAYER } from './filter';
import { compareLines, LINES } from './network';
import { startRide, vehicleById, vehiclesOnLine } from './vehicles';
import { dataMode, hasInternet } from './mode';
import { scheduledDepartures, today } from './timetable';
import { VEHICLES_3D_LAYER } from './vehicles3d';
import { LOCALE, t } from './i18n';

// Click a vehicle, a stop or a line to see its details in a popup.
// Priority when several are under the pointer: vehicle, then stop, then line.

const LINE_HIT_LAYERS = ['tao-tram', 'tao-bus'];
const STOP_LAYER = 'tao-stops';
const HIT_PX = 6;
const DEPARTURES_REFRESH_MS = 30_000;

let openStopImpl: ((stopId: string, name: string, lngLat: [number, number], preferSide?: boolean) => void) | undefined;

// Open a stop's departures (used by the search bar). preferSide: start on this stop's side.
export function openStop(stopId: string, name: string, lngLat: [number, number], preferSide = true): void {
  openStopImpl?.(stopId, name, lngLat, preferSide);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function chip(ref: string, bg: string, fg: string): string {
  return `<span class="chip" style="--chip-bg:${esc(bg)};--chip-fg:${esc(fg)}">${esc(ref)}</span>`;
}
function lineChip(ref: string): string {
  const l = LINES.get(ref);
  return chip(ref, l?.color ?? '#888', l?.textColor ?? '#fff');
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });

function delayText(seconds?: number): string {
  if (seconds === undefined) return '';
  const min = Math.round(seconds / 60);
  if (min === 0) return `<span class="ok">${t('delay.onTime')}</span>`;
  return min > 0 ? `<span class="late">${t('delay.late', { n: min })}</span>` : `<span class="ok">${t('delay.early', { n: -min })}</span>`;
}

function hitLayers(map: MapboxMap, point: { x: number; y: number }, layers: string[]): GeoJSONFeature[] {
  const present = layers.filter((id) => map.getLayer(id));
  if (!present.length) return [];
  const box: [PointLike, PointLike] = [[point.x - HIT_PX, point.y - HIT_PX], [point.x + HIT_PX, point.y + HIT_PX]];
  return map.queryRenderedFeatures(box, { layers: present });
}

function vehicleHtml(id: string): string {
  const v = vehicleById(id);
  if (!v) return `<p class="muted">${t('vehicle.gone')}</p>`;
  const age = v.timestamp ? Math.max(0, Math.round(Date.now() / 1000 - v.timestamp)) : undefined;
  return `
    <header>${lineChip(v.line)}<h3>${t(v.mode === 'tram' ? 'common.tram' : 'common.bus')} ${esc(v.line)}</h3></header>
    ${v.destination ? `<p>${t('vehicle.to')} <strong>${esc(v.destination)}</strong></p>` : ''}
    ${v.id.startsWith('tt:')
      ? `<p class="muted">${t('vehicle.timetablePos')}</p>`
      : `<p>${delayText(v.delay) || `<span class="muted">${t('vehicle.noDelay')}</span>`}</p>
    <p class="muted">${t('vehicle.id', { id: esc(v.id) })}${age !== undefined ? ` · ${t('vehicle.age', { age: age < 90 ? `${age} s` : `${Math.round(age / 60)} min` })}` : ''}</p>`}
    <button type="button" class="pill" data-ride="${esc(v.id)}">${t('ride.along')}</button>`;
}

function lineHtml(ref: string): string {
  const l = LINES.get(ref);
  if (!l) return '';
  const n = vehiclesOnLine(ref);
  return `
    <header>${lineChip(ref)}<h3>${t(l.mode === 'tram' ? 'common.tram' : 'common.bus')} ${esc(ref)}</h3></header>
    <p>${esc(l.name)}</p>
    <p class="muted">${t('line.termini', { list: l.termini.map(esc).join(', ') })}</p>
    <p>${n ? `<span class="live-dot"></span>${t(l.mode === 'tram' ? (n > 1 ? 'line.tramsRunning' : 'line.tramRunning') : (n > 1 ? 'line.busesRunning' : 'line.busRunning'), { n })}` : `<span class="muted">${t('line.noVehicle')}</span>`}</p>
    <button type="button" class="pill" data-only="${esc(ref)}">${t('line.showOnly')}</button>`;
}

function departureRows(side: StopSide): string {
  const now = Date.now();
  return side.departures.map((x) => {
    const min = Math.round((x.time - now) / 60_000);
    const when = min <= 0 ? t('dep.now') : min < 60 ? `${min} min` : clock(x.time);
    // Real delay vs the timetable, without our +REALTIME_OFFSET_MIN display shift.
    const late = x.realtime ? Math.round((x.time - x.scheduled) / 60_000) - REALTIME_OFFSET_MIN : 0;
    return `<li>${chip(x.line, x.color, x.textColor)}<span class="dest">${esc(x.destination)}</span>
      <span class="when ${x.realtime ? 'rt' : ''}" title="${t(x.realtime ? 'dep.realTime' : 'dep.timetable')} · ${t('dep.scheduled', { time: clock(x.scheduled) })}${late ? ` · ${late > 0 ? '+' : ''}${late} min` : ''}">${x.realtime ? '<span class="live-dot"></span>' : ''}${when}${late >= 2 ? ` <span class="late">+${late}</span>` : ''}</span></li>`;
  }).join('');
}

// Sides you can board from (a side where every trip ends here has no departure to choose).
const boardingSides = (d: StopDepartures): StopSide[] => d.sides.filter((s) => s.towards.length > 0);

function stopHtml(d: StopDepartures, sideId: string): string {
  const lines = [...d.lines].sort(compareLines).map((l) => chip(l.ref, l.color, l.textColor)).join('');
  const sides = boardingSides(d);
  const side = sides.find((s) => s.stopId === sideId) ?? sides[0];
  // One button per side: its lines and where they go ("→ Jules Verne"), plus the platform if it has a name.
  const buttons = sides.map((s) => {
    const quai = /\s-\s(Quai\s.+)$/i.exec(s.name)?.[1];
    return `<button type="button" class="side${s === side ? ' active' : ''}" data-side="${esc(s.stopId)}" aria-pressed="${s === side}">
      <span class="side-lines">${s.lines.map(lineChip).join('')}</span>
      <span class="side-to">→ ${esc(s.towards.slice(0, 2).join(' · '))}</span>
      ${quai ? `<span class="side-quai">${esc(quai)}</span>` : ''}</button>`;
  }).join('');
  const empty = t(d.timetableReady ? 'stop.noDeparture' : 'stop.serverLoading');
  const rows = side ? departureRows(side) : '';
  return `
    <header><h3>${esc(d.stop.name)}</h3></header>
    <div class="chips wrap">${lines}</div>
    ${sides.length > 1 ? `<p class="muted small">${t('stop.whichWay')}</p><div class="sides">${buttons}</div>` : ''}
    ${rows ? `<ul class="departures">${rows}</ul>` : `<p class="muted">${empty}</p>`}
    <p class="muted small">${d.sides.some((x) => x.departures.some((dep) => dep.realtime)) ? `<span class="live-dot"></span>${t('stop.footerLive')}` : t('stop.footerTimetable')}</p>
    ${REALTIME_OFFSET_MIN && d.sides.some((x) => x.departures.some((dep) => dep.realtime)) ? `<p class="note small">${t('stop.offsetNote', { n: REALTIME_OFFSET_MIN })}</p>` : ''}`;
}

export function initPopups(map: MapboxMap): void {
  const popup = new Popup({ className: 'tao-popup', maxWidth: 'min(320px, calc(100vw - 24px))', focusAfterOpen: false });
  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  popup.on('close', () => clearInterval(refreshTimer));


  // Open a stop: all its sides, the chosen one's departures. The popup sits on the chosen side.
  let stopData: StopDepartures | undefined;
  let sideId: string | undefined;
  const showSide = () => {
    if (!stopData || !popup.isOpen()) return;
    const side = boardingSides(stopData).find((s) => s.stopId === sideId) ?? boardingSides(stopData)[0];
    sideId = side?.stopId;
    if (side) popup.setLngLat([side.lon, side.lat]);
    popup.setHTML(stopHtml(stopData, sideId ?? ''));
  };
  openStopImpl = (stopId, name, lngLat, preferSide = true) => {
    clearInterval(refreshTimer);
    stopData = undefined;
    sideId = preferSide ? stopId : undefined;
    popup.setLngLat(lngLat)
      .setHTML(`<header><h3>${esc(name)}</h3></header><p class="muted">${t('stop.loading')}</p>`)
      .addTo(map);
    // Timetable mode, or the server cannot be reached: departures from the timetable (saved copy offline).
    const fromTimetable = async (): Promise<StopDepartures | undefined> => {
      const day = await today();
      return day ? scheduledDepartures(day, stopId) : undefined;
    };
    const load = async () => {
      try {
        let data: StopDepartures | undefined;
        if (dataMode() === 'live') {
          try {
            const res = await fetch(`/api/stops/${encodeURIComponent(stopId)}/departures`, { cache: 'no-store' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            data = (await res.json()) as StopDepartures;
          } catch {
            data = await fromTimetable();
          }
        } else data = await fromTimetable();
        if (!data) throw new Error(hasInternet() ? 'not served today' : 'no saved timetable');
        stopData = data;
        showSide();
      } catch (err) {
        if (popup.isOpen()) popup.setHTML(`<header><h3>${esc(name)}</h3></header><p class="error">${t('stop.unavailable', { error: esc((err as Error).message) })}</p>`);
      }
    };
    void load();
    refreshTimer = setInterval(() => void load(), DEPARTURES_REFRESH_MS);
  };
  const showStop = (feature: GeoJSONFeature) =>
    openStopImpl?.(String(feature.properties?.stop_id), String(feature.properties?.name ?? ''),
      (feature.geometry as GeoJSON.Point).coordinates as [number, number]);

  // Side buttons ("which way are you going?").
  map.getContainer().addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-side]');
    if (!btn) return;
    sideId = btn.dataset.side;
    showSide();
  });

  map.on('click', (e) => {
    clearInterval(refreshTimer);
    const vehicle = hitLayers(map, e.point, [VEHICLES_LAYER, VEHICLES_3D_LAYER])[0];
    if (vehicle) {
      const id = String(vehicle.properties?.id);
      popup.setLngLat(e.lngLat).setHTML(vehicleHtml(id)).addTo(map);
      return;
    }
    const stop = hitLayers(map, e.point, [STOP_LAYER])[0];
    if (stop) return showStop(stop);
    const line = hitLayers(map, e.point, LINE_HIT_LAYERS)
      .sort((a, b) => (a.layer?.id === 'tao-tram' ? -1 : 0) - (b.layer?.id === 'tao-tram' ? -1 : 0))[0];
    if (line) {
      popup.setLngLat(e.lngLat).setHTML(lineHtml(String(line.properties?.ref))).addTo(map);
      return;
    }
    popup.remove();
  });

  // "Ride along" button inside the vehicle popup: camera follows the vehicle.
  map.getContainer().addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-ride]');
    if (!btn) return;
    popup.remove();
    startRide(btn.dataset.ride!);
  });

  // "Show only this line" button inside the line popup.
  map.getContainer().addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-only]');
    if (!btn) return;
    showOnlyLine(btn.dataset.only!);
    popup.remove();
  });

  // Pointer cursor over anything clickable.
  const canvas = map.getCanvas();
  map.on('mousemove', (e) => {
    const hit = hitLayers(map, e.point, [VEHICLES_LAYER, VEHICLES_3D_LAYER, STOP_LAYER, ...LINE_HIT_LAYERS]).length > 0;
    canvas.style.cursor = hit ? 'pointer' : '';
  });
}
