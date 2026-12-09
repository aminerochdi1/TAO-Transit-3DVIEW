import type { Map as MapboxMap } from 'mapbox-gl';
import { MAPBOX } from '../shared/config';
import { makeLayersGlow } from './atmosphere';
import { USE_MAPBOX } from './basemapchoice';

// Map style rows in the map guide, for the online Mapbox map (disabled on the offline Dark Matter map):
// - Light: Auto / Day / Dusk / Night
// - Map: Standard / Faded / Mono
// 3D settings are fixed (no buttons): Mapbox's 3D trees on, shadows off, and "lit" on (our 3D buildings
// and vehicles take the map's light; lines, stops and labels keep their colours).
// Changes the base map in place: our layers stay. Choices are remembered in this browser.

type Light = 'auto' | 'day' | 'dusk' | 'night';
type Look = 'default' | 'faded' | 'monochrome';
type Preset = 'dawn' | 'day' | 'dusk' | 'night';
type Toggles = { trees: boolean; shadows: boolean; lit: boolean };

const KEY = { light: 'tao.mapLight', look: 'tao.mapLook' };
const FIXED_3D: Toggles = { trees: true, shadows: false, lit: true };
const AUTO_CHECK_MS = 10 * 60_000;
const LIMIT_PAUSE_MS = 5 * 60_000; // at most one "Too Many Requests" notice in this time
const NOTICE_MS = 8000;

// Small message at the top of the map; closes by itself or when tapped.
function showNotice(text: string): void {
  let el = document.getElementById('map-notice');
  if (!el) {
    el = document.createElement('div');
    el.id = 'map-notice';
    el.setAttribute('role', 'alert');
    el.addEventListener('click', () => el!.classList.remove('show'));
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(Number(el.dataset.timer));
  el.dataset.timer = String(setTimeout(() => el!.classList.remove('show'), NOTICE_MS));
}
// Our 3D layers (buildings.ts, vehicles3d.ts).
const OUR_3D_LAYERS = ['tao-buildings', 'tao-vehicles-3d'];

function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function save(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked: the choice lasts for this visit only */
  }
}
const pick = <T extends string>(v: string | null, allowed: readonly T[], fallback: T): T =>
  v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;

// Auto: light from the hour in Orléans (rough, ignores the season).
const hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: 'numeric', hour12: false });
function autoPreset(): Preset {
  const h = Number(hourFmt.format(new Date()));
  if (h >= 7 && h < 9) return 'dawn';
  if (h >= 9 && h < 17) return 'day';
  if (h >= 17 && h < 19) return 'dusk';
  return 'night';
}

export function initMapStyle(map: MapboxMap): void {
  const lightGroup = document.getElementById('map-light');
  const lookGroup = document.getElementById('map-look');
  if (!lightGroup || !lookGroup) return;

  let light = pick<Light>(load(KEY.light), ['auto', 'day', 'dusk', 'night'], 'night');
  let look = pick<Look>(load(KEY.look), ['default', 'faded', 'monochrome'], 'default');
  const toggles: Toggles = FIXED_3D;
  let noticeUntil = 0; // one "Too Many Requests" notice per LIMIT_PAUSE_MS

  // Decided at start (main.ts): never ask the map for its style before it has loaded, Mapbox throws.
  const isMapbox = () => USE_MAPBOX;
  const preset = (): Preset => (light === 'auto' ? autoPreset() : light);

  // Base map settings for the current choices. Mapbox's own buildings stay off: ours replace them.
  const standardConfig = () => ({
    ...MAPBOX.config,
    lightPreset: preset(),
    theme: look,
    show3dObjects: toggles.trees,
    show3dBuildings: false,
    show3dFacades: false,
    show3dLandmarks: false,
    show3dTrees: toggles.trees,
  });

  const render = () => {
    const enabled = isMapbox();
    for (const [group, value] of [[lightGroup, light], [lookGroup, look]] as const) {
      group.classList.toggle('disabled', !enabled);
      for (const b of group.querySelectorAll<HTMLButtonElement>('button[data-value]')) {
        b.disabled = !enabled;
        b.setAttribute('aria-pressed', String(b.dataset.value === value));
      }
    }
    const hint = enabled ? '' : 'Only on the online map';
    lightGroup.title = lookGroup.title = hint;
  };

  const apply = () => {
    if (!isMapbox()) return render();
    // Mapbox refuses settings while the style is still loading: try again shortly.
    if (!map.isStyleLoaded()) {
      setTimeout(apply, 300);
      return render();
    }
    for (const [k, v] of Object.entries(standardConfig())) map.setConfigProperty('basemap', k, v);
    for (const id of OUR_3D_LAYERS) {
      if (map.getLayer(id)) map.setPaintProperty(id, 'fill-extrusion-cast-shadows', toggles.shadows);
    }
    makeLayersGlow(map, toggles.lit);
    render();
  };

  // Mapbox answers 429 (Too Many Requests) when this account sends too many tile requests: tell the
  // user once (parts of the map may be missing until Mapbox accepts requests again).
  map.on('error', (e) => {
    const err = e.error as { status?: number } | undefined;
    if (err?.status !== 429 || Date.now() < noticeUntil) return;
    noticeUntil = Date.now() + LIMIT_PAUSE_MS;
    showNotice('Mapbox: too many requests (429). Some parts of the map may be missing for a few minutes.');
  });

  const onClick = (group: HTMLElement, attr: string, choose: (v: string) => void) =>
    group.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>(`button[${attr}]`);
      if (!b || b.disabled) return;
      choose(b.getAttribute(attr)!);
      apply();
    });
  onClick(lightGroup, 'data-value', (v) => save(KEY.light, (light = v as Light)));
  onClick(lookGroup, 'data-value', (v) => save(KEY.look, (look = v as Look)));

  setInterval(() => light === 'auto' && apply(), AUTO_CHECK_MS);
  applyHook = apply;
  render();
}

// Called once all our layers exist (main.ts), so the 3D and lighting choices reach them.
export function applyMapStyle(): void {
  applyHook?.();
}
let applyHook: (() => void) | undefined;
