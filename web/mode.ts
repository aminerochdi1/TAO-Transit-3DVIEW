// Live or timetable data.
// - live: vehicles and delays from TAO's live feeds (through our server).
// - timetable: vehicles placed on their routes by the timetable alone, departures from the timetable.
//   Works without our server or internet once the timetable is saved on the device (offline.ts).
// You choose with the switch in the map guide; the app also falls back to the timetable by itself when
// the device has no internet, or when the live connection stays down, and returns to live afterwards.

export type DataMode = 'live' | 'timetable';
export type ModeReason = 'chosen' | 'no-internet' | 'live-down';

const STORAGE_KEY = 'tao.dataMode';

function stored(): DataMode {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'timetable' ? 'timetable' : 'live';
  } catch {
    return 'live';
  }
}

let chosen: DataMode = stored();
let noInternet = typeof navigator !== 'undefined' && navigator.onLine === false;
let liveDown = false;
const listeners: ((mode: DataMode, reason: ModeReason | undefined) => void)[] = [];

export const chosenMode = (): DataMode => chosen;
export const dataMode = (): DataMode => (chosen === 'timetable' || noInternet || liveDown ? 'timetable' : 'live');
// Why timetable mode is on (undefined in live mode).
export function modeReason(): ModeReason | undefined {
  if (chosen === 'timetable') return 'chosen';
  if (noInternet) return 'no-internet';
  if (liveDown) return 'live-down';
  return undefined;
}
export const hasInternet = (): boolean => !noInternet;

export const onModeChange = (fn: (mode: DataMode, reason: ModeReason | undefined) => void): void => void listeners.push(fn);

function changed(before: DataMode, beforeReason: ModeReason | undefined): void {
  if (before === dataMode() && beforeReason === modeReason()) return;
  for (const fn of listeners) fn(dataMode(), modeReason());
}

function update(fn: () => void): void {
  const before = dataMode();
  const reason = modeReason();
  fn();
  changed(before, reason);
}

export function chooseMode(mode: DataMode): void {
  update(() => {
    chosen = mode;
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // not remembered (private browsing): fine
    }
  });
}

// Called by vehicles.ts: the live connection has been down for a while / is back.
export function setLiveDown(down: boolean): void {
  if (down !== liveDown) update(() => (liveDown = down));
}

window.addEventListener('offline', () => update(() => (noInternet = true)));
window.addEventListener('online', () => update(() => (noInternet = false)));
