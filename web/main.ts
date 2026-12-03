import { GeolocateControl, MapLibreMap, NavigationControl, ScaleControl, setWorkerUrl } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { BASEMAP_STYLE, ORLEANS_VIEW } from '../shared/config';
import { lockToBoundary } from './boundary';
import { applyAtmosphere } from './atmosphere';
import { hideLoaderWhenReady } from './loader';
import { addNetwork } from './network';
import { addBuildings } from './buildings';
import { styleBasemap } from './basemap';
import { fillGuide, initGuide } from './guide';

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
});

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
const networkReady = addNetwork(map).then(fillGuide, (err) => console.error('Network not loaded:', err));

// Sky above the horizon and lighting for 3D buildings.
applyAtmosphere(map, document.getElementById('sky')!);

// "Where am I" button. Browsers only allow geolocation on https or localhost.
const geolocate = new GeolocateControl({
  positionOptions: { enableHighAccuracy: true },
  trackUserLocation: true,
  showAccuracyCircle: true,
  fitBoundsOptions: { maxZoom: 17 },
});
map.addControl(geolocate, 'top-right');

const status = document.getElementById('status');
const geoStatus = document.getElementById('geo-status');

geolocate.on('geolocate', (e) => {
  if (!geoStatus) return;
  const { latitude, longitude, accuracy } = e.coords;
  geoStatus.textContent = `You: ${latitude.toFixed(5)}, ${longitude.toFixed(5)} (±${Math.round(accuracy)} m)`;
  geoStatus.classList.remove('error');
});
geolocate.on('outofmaxbounds', () => {
  if (!geoStatus) return;
  geoStatus.textContent = 'You are outside Orléans Métropole';
  geoStatus.classList.add('error');
});
geolocate.on('error', () => {
  if (!geoStatus) return;
  geoStatus.textContent = 'Location unavailable (permission denied or no signal)';
  geoStatus.classList.add('error');
});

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
  await Promise.all([boundaryReady, networkReady, buildingsReady]);
  await map.once('idle');
})();
void hideLoaderWhenReady([mapReady, firstStatus]);
