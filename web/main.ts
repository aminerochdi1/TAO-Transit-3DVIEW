import { AttributionControl, MapLibreMap, NavigationControl, ScaleControl, setWorkerUrl } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { BASEMAP_STYLE, ORLEANS_VIEW } from '../shared/config';
import { lockToBoundary, placeBoundaryUnder3d } from './boundary';
import { applyAtmosphere } from './atmosphere';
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

// MapLibre 6 looks for its worker next to its own bundle, which Vite moves. Point it at the real file.
setWorkerUrl(maplibreWorkerUrl);

const map = new MapLibreMap({
  container: 'map',
  style: BASEMAP_STYLE,
  center: ORLEANS_VIEW.center,
  zoom: ORLEANS_VIEW.zoom,
  pitch: ORLEANS_VIEW.pitch,
  bearing: ORLEANS_VIEW.bearing,
  maxPitch: 85,
  attributionControl: false, // added below, after the other buttons
});
const styleLoaded = map.once('load');

// Handle for debugging in the browser console (window.taoMap).
(window as unknown as { taoMap: MapLibreMap }).taoMap = map;

map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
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
});
onVehicles(showLiveStatus);

// Live / Timetable switch and the offline copy (service worker, "Save for offline").
initModeSwitch();
initSaveOffline(map);
registerServiceWorker();
refreshSavedTimetables();

// Click a vehicle, stop or line for details.
initPopups(map);

// Sky above the horizon and lighting for 3D buildings.
applyAtmosphere(map, document.getElementById('sky')!);

// Live location: the dot keeps moving and the camera follows you (location.ts).
addLocation(map, document.getElementById('geo-status'));

// Map credits. Wide screens: full line at the bottom right. Below 1100 px they would run under the map
// guide, so they fold into an (i) button; on phones that button goes in the button column at the top
// right, where the opened credits have free space. Placed again when the screen size changes.
let credits: AttributionControl | undefined;
function placeCredits(): void {
  if (credits) map.removeControl(credits);
  credits = new AttributionControl({ compact: window.innerWidth <= 1100 });
  map.addControl(credits, isCompact() ? 'top-right' : 'bottom-right');
  // MapLibre opens folded credits by itself when added and whenever a data source brings new credits.
  // Keep them folded unless you tap the (i) button yourself.
  const el = map.getContainer().querySelector<HTMLElement>('.maplibregl-ctrl-attrib');
  if (!el) return;
  let tappedAt = 0;
  el.addEventListener('click', () => (tappedAt = performance.now()), true);
  const fold = () => {
    if (!el.classList.contains('maplibregl-compact-show') || performance.now() - tappedAt < 1000) return;
    el.classList.remove('maplibregl-compact-show');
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
    status.textContent = `Server ${body.ok ? 'OK' : 'error'} · ${new Date(body.time).toLocaleTimeString()}`;
    status.classList.toggle('error', !body.ok);
  } catch {
    status.textContent = `Server unreachable · ${new Date().toLocaleTimeString()}`;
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
  await map.once('idle');
})();
void hideLoaderWhenReady([mapReady, firstStatus]);
