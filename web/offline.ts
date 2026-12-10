import type { Map as MapboxMap } from 'mapbox-gl';
import { BASEMAP_STYLE } from '../shared/config';
import { addDays, parisDate, timetableUrl } from './timetable';
import { t } from './i18n';
import { trackFeature } from './stats';

// "Save for offline": downloads everything the map needs (app, map data, 3D buildings, base map of the
// métropole, and the next 7 days of timetables) into the device's storage, through the service worker
// (public/sw.js), so the app opens and works in timetable mode without internet.

const SAVE_DAYS = 7;
const TILE_ZOOMS = { basemap: [10, 14], buildings: [13, 14] } as const;
const PARALLEL = 6;
const STORAGE_KEY = 'tao.offlineSavedAt';
// Character ranges for map labels: Latin, Latin extended (é, è, ç), punctuation (·, →).
const GLYPH_RANGES = ['0-255', '256-511', '8192-8447'];

export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Offline support unavailable:', err));
}

export const savedAt = (): number | undefined => {
  try {
    return Number(localStorage.getItem(STORAGE_KEY)) || undefined;
  } catch {
    return undefined;
  }
};

// Web Mercator tile numbers covering a box at a zoom.
function tiles(bounds: [number, number, number, number], z: number): [number, number][] {
  const n = 2 ** z;
  const x = (lon: number) => Math.floor(((lon + 180) / 360) * n);
  const y = (lat: number) => {
    const r = (lat * Math.PI) / 180;
    return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  };
  const out: [number, number][] = [];
  for (let tx = x(bounds[0]); tx <= x(bounds[2]); tx++) for (let ty = y(bounds[3]); ty <= y(bounds[1]); ty++) out.push([tx, ty]);
  return out;
}

const tileUrl = (template: string, z: number, x: number, y: number) =>
  template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));

async function basemapUrls(bounds: [number, number, number, number]): Promise<string[]> {
  const style = (await (await fetch(BASEMAP_STYLE)).json()) as {
    sources: Record<string, { type: string; url?: string; tiles?: string[] }>;
    glyphs?: string;
    sprite?: string;
    layers: { layout?: { 'text-font'?: string[] } }[];
  };
  const urls = [BASEMAP_STYLE];
  for (const source of Object.values(style.sources)) {
    if (source.type !== 'vector') continue;
    let templates = source.tiles;
    if (source.url) {
      urls.push(source.url);
      templates = ((await (await fetch(source.url)).json()) as { tiles: string[] }).tiles;
    }
    for (const template of templates ?? []) {
      for (let z: number = TILE_ZOOMS.basemap[0]; z <= TILE_ZOOMS.basemap[1]; z++) {
        for (const [x, y] of tiles(bounds, z)) urls.push(tileUrl(template, z, x, y));
      }
    }
  }
  if (style.sprite) for (const suffix of ['.json', '.png', '@2x.json', '@2x.png']) urls.push(style.sprite + suffix);
  if (style.glyphs) {
    const stacks = new Set(style.layers.flatMap((l) => (l.layout?.['text-font'] ? [l.layout['text-font'].join(',')] : [])));
    stacks.add('Metropolis Regular,Noto Sans Regular'); // our own labels
    for (const stack of stacks) {
      for (const range of GLYPH_RANGES) urls.push(style.glyphs.replace('{fontstack}', stack).replace('{range}', range));
    }
  }
  return urls;
}

export type SaveProgress = { done: number; total: number; failed: number; bytes: number; failedUrls: string[] };

export async function saveForOffline(map: MapboxMap, onProgress: (p: SaveProgress) => void): Promise<SaveProgress> {
  if (!('serviceWorker' in navigator)) throw new Error(t('offline.cannot'));
  trackFeature('offline');
  // The service worker must be running (some embedded browsers block them).
  const ready = await Promise.race([
    navigator.serviceWorker.ready.then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), 10_000)),
  ]);
  if (!ready) throw new Error(t('offline.blocked'));
  // Ask the browser not to clear this storage when space runs low (granted on installed apps).
  await navigator.storage?.persist?.().catch(() => false);

  const bounds = (() => {
    const b = map.getMaxBounds() ?? map.getBounds();
    return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] as [number, number, number, number];
  })();

  // The app itself: the page and every file it loaded from our server.
  const app = new Set<string>(['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png', '/sounds/stop-alert.mp3']);
  for (const e of performance.getEntriesByType('resource')) {
    const u = new URL(e.name);
    if (u.origin === location.origin && !u.pathname.startsWith('/api/') && !u.pathname.startsWith('/data/')) app.add(u.pathname + u.search);
  }
  const data = ['/api/boundary', '/data/routes.geojson', '/data/stops.geojson', '/data/landmarks.geojson'];
  for (let z: number = TILE_ZOOMS.buildings[0]; z <= TILE_ZOOMS.buildings[1]; z++) {
    for (const [x, y] of tiles(bounds, z)) data.push(`/data/buildings/${z}/${x}/${y}.pbf`);
  }
  const days = Array.from({ length: SAVE_DAYS }, (_, i) => timetableUrl(addDays(parisDate(), i)));
  const urls = [...app, ...data, ...days, ...(await basemapUrls(bounds))];

  const progress: SaveProgress = { done: 0, total: urls.length, failed: 0, bytes: 0, failedUrls: [] };
  onProgress({ ...progress });
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const url = urls[next++];
      try {
        // Through the service worker, which keeps a copy. 404 = no service that day / no tile there.
        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok && res.status !== 404) throw new Error(String(res.status));
        progress.bytes += (await res.arrayBuffer()).byteLength;
      } catch {
        progress.failed++;
        progress.failedUrls.push(url);
      }
      progress.done++;
      onProgress({ ...progress });
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  try {
    localStorage.setItem(STORAGE_KEY, String(Date.now()));
  } catch {
    // not remembered: the copy is still saved
  }
  return progress;
}

// Saved copy kept fresh: when online, fetch the coming days' timetables again (small, ~80 KB each).
export function refreshSavedTimetables(): void {
  if (!savedAt() || !navigator.onLine) return;
  for (let i = 0; i < SAVE_DAYS; i++) void fetch(timetableUrl(addDays(parisDate(), i))).catch(() => undefined);
}
