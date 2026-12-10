import type { LiveVehicle, TripDetails } from '../shared/live';
import { REALTIME_OFFSET_MIN } from '../shared/config';
import { LINES } from './network';
import { LOCALE, t } from './i18n';
import { dataMode } from './mode';
import { scheduledTrip, today } from './timetable';
import { showNotice } from './notice';
import { trackFeature } from './stats';

// Ride-along panel: line and destination, next stop with its time, a strip of the stops around the
// vehicle, the list of the next stops, and where the data comes from. Filled by vehicles.ts while riding.

const AT_STOP_M = 15; // closer than this to a stop: the vehicle is at it
const STRIP_BEFORE = 2; // stops already passed shown in the strip
const STRIP_AFTER = 3; // stops ahead shown in the strip
const LIST_MAX = 5; // next stops listed (the strip already shows the closest ones)
const ALERT_BEFORE_MIN = 2; // "alert me before my stop": this long before the expected time
const ALERT_CHECK_MS = 5000; // checked on a timer, so it also works while the page is in the background

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clock = (ms: number) => new Date(ms).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
const minutesTo = (ms: number) => Math.max(0, Math.round((ms - Date.now()) / 60_000));
function ago(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const m = Math.floor(seconds / 60);
  return seconds % 60 ? `${m} min ${seconds % 60} s` : `${m} min`;
}

let trip: TripDetails | undefined;
let tripFor: string | undefined; // vehicle id the trip belongs to
let loading = 0;
// Stop chosen for an alert (index in trip.stops), for the vehicle being followed.
let alert: { vehicleId: string; line: string; index: number; name: string; timer: number } | undefined;

async function loadTrip(v: LiveVehicle): Promise<TripDetails | undefined> {
  if (!v.tripId) return undefined;
  if (v.id.startsWith('tt:') || dataMode() !== 'live') {
    const day = await today();
    return day ? scheduledTrip(day, v.tripId) : undefined;
  }
  try {
    const res = await fetch(`/api/trips/${encodeURIComponent(v.tripId)}`, { cache: 'no-store' });
    if (res.ok) return (await res.json()) as TripDetails;
  } catch {
    /* offline: the timetable below */
  }
  const day = await today();
  return day ? scheduledTrip(day, v.tripId) : undefined;
}

// New vehicle to ride: header now, stops when they arrive.
export function openRidePanel(v: LiveVehicle): void {
  if (alert && alert.vehicleId !== v.id) clearAlert();
  trip = undefined;
  tripFor = v.id;
  const call = ++loading;
  renderHeader(v);
  const list = el('ride-stops');
  if (list) list.innerHTML = `<li class="muted">${t('ride.loading')}</li>`;
  void loadTrip(v).then((d) => {
    if (call !== loading) return; // another vehicle was chosen meanwhile
    trip = d;
    if (!d && list) list.innerHTML = `<li class="muted">${t('ride.noStops')}</li>`;
  });
}

// Trip times change with TAO's updates: reload them now and then while riding.
export function refreshRideTrip(v: LiveVehicle): void {
  if (tripFor !== v.id) return openRidePanel(v);
  const call = loading;
  void loadTrip(v).then((d) => {
    if (call === loading && d) trip = d;
  });
}

function renderHeader(v: LiveVehicle): void {
  const line = LINES.get(v.line);
  const chip = el('ride-line');
  if (chip) {
    chip.textContent = v.line;
    chip.style.setProperty('--chip-bg', line?.color ?? '#888');
    chip.style.setProperty('--chip-fg', line?.textColor ?? '#fff');
  }
  const kind = el('ride-kind');
  if (kind) kind.textContent = `${t(v.mode === 'tram' ? 'common.tram' : 'common.bus')} ${v.line}`;
  const to = el('ride-to');
  if (to) to.textContent = v.destination ?? '';
}

// Called twice a second while riding, with the vehicle and where it is drawn (metres along its line).
export function updateRidePanel(v: LiveVehicle, shown: number | undefined): void {
  currentVehicle = v;
  lastShown = shown;
  renderHeader(v);
  const live = !v.id.startsWith('tt:');
  const badge = el('ride-badge');
  if (badge) {
    badge.textContent = t(live ? 'ride.realtime' : 'ride.scheduled');
    badge.classList.toggle('live', live);
  }
  if (!trip) return renderInfo(v, live);

  const stops = trip.stops;
  // Next stop: the first one not yet reached (the current one while the vehicle stands at it).
  // Vehicle not placed on its line (no route match): the first stop whose time is still to come.
  const now = Date.now();
  let next = shown !== undefined ? stops.findIndex((s) => s.dist > shown - AT_STOP_M) : stops.findIndex((s) => s.time > now - 30_000);
  if (next < 0) next = stops.length; // past the last stop
  const atStop = shown !== undefined && next < stops.length && Math.abs(stops[next].dist - shown) < AT_STOP_M;

  // Next stop line.
  const nextName = el('ride-next-name');
  const nextEta = el('ride-next-eta');
  const nextClock = el('ride-next-clock');
  const nextLabel = el('ride-next-label');
  if (next < stops.length) {
    const s = stops[next];
    if (nextLabel) nextLabel.textContent = t(atStop ? 'ride.atStop' : 'ride.nextStop');
    if (nextName) nextName.textContent = s.name;
    if (nextEta) nextEta.textContent = `${minutesTo(s.time)} min`;
    if (nextClock) nextClock.textContent = clock(s.time);
  } else {
    if (nextLabel) nextLabel.textContent = t('ride.end');
    if (nextName) nextName.textContent = stops[stops.length - 1]?.name ?? '';
    if (nextEta) nextEta.textContent = '';
    if (nextClock) nextClock.textContent = '';
  }

  // Strip: a few stops behind, the vehicle, a few ahead.
  const strip = el('ride-strip');
  if (strip) {
    const from = Math.max(0, next - STRIP_BEFORE);
    const to = Math.min(stops.length, next + STRIP_AFTER);
    const node = (i: number) => {
      const s = stops[i];
      const passed = i < next;
      return `<li class="${passed ? 'passed' : ''}"><i class="dot"></i><span class="name">${esc(s.name)}</span>${passed ? '' : `<span class="time">${clock(s.time)}</span>`}</li>`;
    };
    const icon = `<li class="vehicle"><i>${esc(v.line)}</i></li>`;
    const items: string[] = [];
    for (let i = from; i < to; i++) {
      if (i === next && !atStop) items.push(icon);
      items.push(node(i));
      if (i === next && atStop) items[items.length - 1] = items[items.length - 1].replace('<i class="dot"></i>', '<i class="dot here"></i>');
    }
    if (next >= stops.length) items.push(icon);
    strip.innerHTML = items.join('');
    strip.style.setProperty('--line', LINES.get(v.line)?.color ?? '#888');
  }

  const progress = el('ride-progress');
  if (progress) progress.textContent = next < stops.length ? t('ride.stopOf', { n: next + 1, total: stops.length }) : '';

  // Next stops list.
  const list = el('ride-stops');
  if (list) {
    // Each stop is a button: tap it to be alerted before the vehicle gets there.
    const alerted = alert?.vehicleId === v.id ? alert.index : -1;
    const rows = stops.slice(next, next + LIST_MAX).map((s, k) => {
      const i = next + k;
      const on = i === alerted;
      return `<li class="${k === 0 ? 'first' : ''}${on ? ' alerted' : ''}"><button type="button" data-stop="${i}" aria-pressed="${on}"><span class="name">${esc(s.name)}${on ? `<span class="alert-tag">${t('ride.alertTag')}</span>` : ''}</span><span class="time">${k === 0 ? `${minutesTo(s.time)} min` : clock(s.time)}</span></button></li>`;
    });
    // The alerted stop is further than the list: show it at the end.
    if (alerted >= next + LIST_MAX && alerted < stops.length) {
      const s = stops[alerted];
      rows.push(`<li class="alerted"><button type="button" data-stop="${alerted}" aria-pressed="true"><span class="name">${esc(s.name)}<span class="alert-tag">${t('ride.alertTag')}</span></span><span class="time">${clock(s.time)}</span></button></li>`);
    }
    list.innerHTML = rows.join('') || `<li class="muted">${t('ride.end')}</li>`;
    const hint = el('ride-alert-hint');
    if (hint) hint.textContent = alert?.vehicleId === v.id ? t('ride.alertSet', { stop: alert.name }) : t('ride.alertHint');
    list.style.setProperty('--line', LINES.get(v.line)?.color ?? '#888');
  }
  renderInfo(v, live);
}

function renderInfo(v: LiveVehicle, live: boolean): void {
  const info = el('ride-info');
  if (!info) return;
  const rows: string[] = [];
  if (live && v.timestamp) rows.push(t('ride.positionAge', { age: ago(Math.max(0, Math.round(Date.now() / 1000 - v.timestamp))) }));
  rows.push(t(live && trip?.stops.some((s) => s.realtime) ? 'ride.timesLive' : 'ride.timesTimetable'));
  if (live && v.delay !== undefined) {
    const min = Math.round(v.delay / 60);
    rows.push(min === 0 ? t('delay.onTime') : min > 0 ? t('delay.late', { n: min }) : t('delay.early', { n: -min }));
  }
  if (live && REALTIME_OFFSET_MIN && trip?.stops.some((s) => s.realtime)) rows.push(t('ride.offset', { n: REALTIME_OFFSET_MIN }));
  info.innerHTML = rows.map((r) => `<li>${esc(r)}</li>`).join('');
}

// ---------- "Alert me before my stop" ----------

function clearAlert(): void {
  if (alert) clearInterval(alert.timer);
  alert = undefined;
}

// Stop following: no alert any more.
export function closeRidePanel(): void {
  clearAlert();
  trip = undefined;
  tripFor = undefined;
}

// Sound played with the alert (web/public/sounds/stop-alert.mp3, from Assets/Audio).
const ALERT_SOUND = '/sounds/stop-alert.mp3';
let sound: HTMLAudioElement | undefined;
// Browsers (iPhone above all) only let a page play sound it has started during a tap: the tap that sets
// the alert plays it once silently, so the real alert can play later without a tap.
function unlockSound(): void {
  sound ??= new Audio(ALERT_SOUND);
  sound.muted = true;
  void sound.play().then(() => {
    sound!.pause();
    sound!.currentTime = 0;
    sound!.muted = false;
  }).catch(() => {
    if (sound) sound.muted = false;
  });
}
function playSound(): void {
  sound ??= new Audio(ALERT_SOUND);
  sound.muted = false;
  sound.currentTime = 0;
  void sound.play().catch(() => undefined); // blocked: the message and vibration still show
}

async function notify(title: string, body: string): Promise<void> {
  showNotice(`${title} · ${body}`, 15_000);
  playSound();
  navigator.vibrate?.([300, 120, 300]);
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    // Android only shows notifications through the service worker.
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(title, { body, icon: '/icons/icon-192.png', tag: 'tao-stop-alert' });
    else new Notification(title, { body, icon: '/icons/icon-192.png' });
  } catch {
    /* the in-page message above is enough */
  }
}

function checkAlert(): void {
  if (!alert || !trip || tripFor !== alert.vehicleId) return;
  const s = trip.stops[alert.index];
  if (!s) return clearAlert();
  const min = (s.time - Date.now()) / 60_000;
  if (min > ALERT_BEFORE_MIN) return;
  const { line, name } = alert;
  clearAlert();
  void notify(t('ride.alertTitle', { stop: name }), t('ride.alertBody', { line, stop: name, n: Math.max(0, Math.round(min)) }));
}

async function setAlert(v: LiveVehicle, index: number): Promise<void> {
  const s = trip?.stops[index];
  if (!s) return;
  if (alert?.vehicleId === v.id && alert.index === index) {
    clearAlert(); // tapped again: cancel
    return;
  }
  clearAlert();
  unlockSound();
  trackFeature('alert');
  alert = { vehicleId: v.id, line: `${t(v.mode === 'tram' ? 'common.tram' : 'common.bus')} ${v.line}`, index, name: s.name, timer: window.setInterval(checkAlert, ALERT_CHECK_MS) };
  // Ask for notifications the first time (needs this tap). Refused: the in-page message still shows.
  if ('Notification' in window && Notification.permission === 'default') {
    try {
      await Notification.requestPermission();
    } catch {
      /* older browsers */
    }
  }
  if (!('Notification' in window) || Notification.permission !== 'granted') showNotice(t('ride.alertPageOnly'));
  checkAlert();
}

// Taps on the next stops list.
let currentVehicle: LiveVehicle | undefined;
document.getElementById('ride-stops')?.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-stop]');
  if (!b || !currentVehicle) return;
  void setAlert(currentVehicle, Number(b.dataset.stop)).then(() => updateRidePanel(currentVehicle!, lastShown));
});
let lastShown: number | undefined;
