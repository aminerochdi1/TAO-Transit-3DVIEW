// First: sets the language (/fr or /en) and translates the page before anything else runs.
import { LANG, LOCALE, t } from './i18n';
import mapboxgl, { AttributionControl, NavigationControl, ScaleControl } from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import './style.css';
import { BASEMAP_STYLE, MAPBOX, MAX_PITCH, ORLEANS_VIEW } from '../shared/config';
import { USE_MAPBOX } from './basemapchoice';
import { lockToBoundary, placeBoundaryUnder3d } from './boundary';
import { applyAtmosphere, makeLayersGlow, placeUnderMapbox3d } from './atmosphere';
import { hideLoaderWhenReady } from './loader';
import { addNetwork } from './network';
import { addBuildings } from './buildings';
import { styleBasemap } from './basemap';
import { addLandmarks } from './landmarks';
import { addLocation } from './location';
import { isCompact, onCompactChange } from './layout';
import { fillGuide, initGuide, initModeSwitch, initSaveOffline, showLiveStatus } from './guide';
import { refreshSavedTimetables, registerServiceWorker } from './offline';
import { initLineFilter } from './filter';
import { addVehicles, onVehicles } from './vehicles';
import { initPopups } from './popups';
import { initSearch } from './search';
import { applyMapStyle, initMapStyle } from './mapstyle';
import { initPrivacy, PrivacyControl } from './privacy';
import { initStats } from './stats';

// Base map: Mapbox Standard (night) when online. Without internet, the free Dark Matter map, which is
// the one "Save for offline" keeps (Mapbox's terms do not allow keeping their map for offline use).
const online = USE_MAPBOX;
const map = new mapboxgl.Map({
  container: 'map',
  accessToken: import.meta.env.VITE_MAPBOX_TOKEN,
  language: LANG, // Mapbox place and street names
  // Online: our own (empty) style that imports Mapbox Standard as "basemap", so the base map can be
  // swapped (Satellite) without touching our layers. Glyphs: fonts for our own labels.
  style: online
    ? {
        version: 8,
        glyphs: 'mapbox://fonts/mapbox/{fontstack}/{range}.pbf',
        imports: [{ id: 'basemap', url: MAPBOX.style, config: MAPBOX.config }],
        sources: {},
        layers: [],
      }
    : BASEMAP_STYLE,
  center: ORLEANS_VIEW.center,
  zoom: ORLEANS_VIEW.zoom,
  pitch: ORLEANS_VIEW.pitch,
  bearing: ORLEANS_VIEW.bearing,
  maxPitch: MAX_PITCH,
  attributionControl: false, // added below, after the other buttons
  logoPosition: 'bottom-right', // bottom left is under the map guide
});
const styleLoaded = map.once('load');

// Handle for debugging in the browser console (window.taoMap).
(window as unknown as { taoMap: mapboxgl.Map }).taoMap = map;

map.addControl(new NavigationControl({ visualizePitch: MAX_PITCH > 0 }), 'top-right');
map.addControl(new ScaleControl(), 'bottom-right');

// Blue water, green grass/parks/woods on the dark base map.
styleBasemap(map);

// Keep the camera on Orléans Métropole and dim the area outside it.
const boundaryReady = lockToBoundary(map);

// 3D buildings (IGN BD TOPO). Added before the network so transit lines are drawn on top.
const buildingsReady = addBuildings(map);

// TAO bus and tram lines, stops; the map guide shows the line badges once loaded.
initGuide();
const networkReady = addNetwork(map).then(
  (summary) => {
    fillGuide(summary);
    initLineFilter(map, summary);
    initSearch(map).catch((err) => console.error('Search not ready:', err));
  },
  (err) => console.error('Network not loaded:', err),
);

// On top of the network: names of cathedrals, churches, museums and monuments, then the live vehicles
// (green squares = trams, yellow squares = buses).
const landmarksReady = Promise.all([styleLoaded, networkReady, boundaryReady]).then(() => {
  addLandmarks(map);
  addVehicles(map);
  placeBoundaryUnder3d(map);
  placeUnderMapbox3d(map);
  makeLayersGlow(map);
  applyMapStyle(); // saved light, look and 3D choices, now that our layers exist
});
onVehicles(showLiveStatus);

// Live / Timetable switch and the offline copy (service worker, "Save for offline").
initModeSwitch();
initSaveOffline(map);
registerServiceWorker();
refreshSavedTimetables();

// Click a vehicle, stop or line for details.
initPopups(map);

// Privacy page link and the first-visit privacy notice.
initPrivacy();
initStats();

// Map style rows in the guide (light and look of the Mapbox map).
initMapStyle(map);

// Night sky and fog (Mapbox Standard brings its own; set here for the offline map).
applyAtmosphere(map);

// Live location: the dot keeps moving and the camera follows you (location.ts).
addLocation(map, document.getElementById('geo-status'));

// Privacy page button, under the location button.
map.addControl(new PrivacyControl(), 'top-right');

// Map credits. Wide screens: full line at the bottom right. Below 1100 px they would run under the map
// guide, so they fold into an (i) button; on phones that button goes in the button column at the top
// right, where the opened credits have free space. Placed again when the screen size changes.
let credits: AttributionControl | undefined;
function placeCredits(): void {
  if (credits) map.removeControl(credits);
  credits = new AttributionControl({ compact: window.innerWidth <= 1100 });
  map.addControl(credits, isCompact() ? 'top-right' : 'bottom-right');
  // Mapbox opens folded credits by itself when added and whenever a data source brings new credits.
  // Keep them folded unless you tap the (i) button yourself.
  const el = map.getContainer().querySelector<HTMLElement>('.mapboxgl-ctrl-attrib');
  if (!el) return;
  let tappedAt = 0;
  el.addEventListener('click', () => (tappedAt = performance.now()), true);
  const fold = () => {
    if (!el.classList.contains('mapboxgl-compact-show') || performance.now() - tappedAt < 1000) return;
    el.classList.remove('mapboxgl-compact-show');
    el.removeAttribute('open');
  };
  new MutationObserver(fold).observe(el, { attributes: true, attributeFilter: ['class', 'open'] });
  fold();
}
placeCredits();
onCompactChange(placeCredits);
let wide = window.innerWidth > 1100;
window.addEventListener('resize', () => {
  if (wide !== window.innerWidth > 1100) {
    wide = !wide;
    placeCredits();
  }
});

const status = document.getElementById('status');

async function showServerStatus(): Promise<void> {
  if (!status) return;
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    const body = (await res.json()) as { ok: boolean; time: string };
    status.textContent = t(body.ok ? 'server.ok' : 'server.error', { time: new Date(body.time).toLocaleTimeString(LOCALE) });
    status.classList.toggle('error', !body.ok);
  } catch {
    status.textContent = t('server.unreachable', { time: new Date().toLocaleTimeString(LOCALE) });
    status.classList.add('error');
  }
}

// Check the server now, then every minute.
const STATUS_INTERVAL_MS = 60_000;
const firstStatus = showServerStatus();
setInterval(() => void showServerStatus(), STATUS_INTERVAL_MS);

// Loader: hide once the boundary, building and network layers are added and the map has finished drawing them.
const mapReady = (async () => {
  await Promise.all([boundaryReady, networkReady, buildingsReady, landmarksReady]);
  // Wait until everything in view is loaded: base map tiles and our 3D buildings tiles
  // (/data/buildings). Not the 'idle' event: moving vehicles update the map 10 times a second, so
  // 'idle' can take a long time. The loader itself gives up after 20 s (loader.ts).
  const ready = () =>
    map.areTilesLoaded() && (!map.getSource('tao-buildings') || map.isSourceLoaded('tao-buildings'));
  while (!ready()) await new Promise((r) => setTimeout(r, 150));
})();

// First vehicles from the server (live or timetable), so the map opens with them already on it.
const firstVehicles = new Promise<void>((resolve) => onVehicles(() => resolve()));
void hideLoaderWhenReady([mapReady, firstStatus, firstVehicles]);
