import type { Map as MapboxMap } from 'mapbox-gl';
import { distanceM, STOP_GROUP_M, stopBaseName } from '../shared/stops';
import { compareLines, LINES } from './network';
import { openStop } from './popups';
import { t } from './i18n';

// Search bar (top centre): type a stop or station name, pick it, the map flies there and opens its
// departures with the "which way are you going?" choice. Markup in index.html (#search).

const MAX_RESULTS = 8;

type Place = {
  id: string; // one of its stop_ids (a tram platform if any)
  name: string;
  lon: number;
  lat: number;
  lines: string[];
  tram: boolean;
  key: string; // normalised name for matching
};

type StopFeature = {
  properties: { stop_id: string; name: string; lines: string; tram: boolean };
  geometry: { coordinates: [number, number] };
};

// Lower case, no accents, punctuation as spaces: "saint aignan" finds "Saint-Aignan".
const normalise = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function groupStops(features: StopFeature[]): Place[] {
  const places: (Place & { members: { lat: number; lon: number }[] })[] = [];
  for (const f of features) {
    const [lon, lat] = f.geometry.coordinates;
    const name = stopBaseName(f.properties.name);
    const lines = f.properties.lines ? f.properties.lines.split(' ') : [];
    const place = places.find((p) => p.name === name && p.members.some((m) => distanceM(m, { lat, lon }) <= STOP_GROUP_M));
    if (!place) {
      places.push({ id: f.properties.stop_id, name, lon, lat, lines, tram: f.properties.tram, key: normalise(name), members: [{ lat, lon }] });
      continue;
    }
    place.members.push({ lat, lon });
    place.lon = place.members.reduce((a, m) => a + m.lon, 0) / place.members.length;
    place.lat = place.members.reduce((a, m) => a + m.lat, 0) / place.members.length;
    for (const l of lines) if (!place.lines.includes(l)) place.lines.push(l);
    if (f.properties.tram && !place.tram) {
      place.tram = true;
      place.id = f.properties.stop_id;
    }
  }
  return places.map(({ members: _, ...p }) => p);
}

function rank(p: Place, q: string): number {
  if (p.key === q) return 0;
  if (p.key.startsWith(q)) return 1;
  if (p.key.includes(` ${q}`)) return 2;
  if (p.key.includes(q)) return 3;
  return -1;
}

function search(places: Place[], query: string): Place[] {
  const q = normalise(query);
  if (!q) return [];
  return places
    .map((p) => ({ p, r: rank(p, q) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || Number(b.p.tram) - Number(a.p.tram) || b.p.lines.length - a.p.lines.length || a.p.name.localeCompare(b.p.name, 'fr'))
    .slice(0, MAX_RESULTS)
    .map((x) => x.p);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function chips(lines: string[]): string {
  return lines
    .map((ref) => LINES.get(ref) ?? { ref, mode: 'bus' as const, color: '#888', textColor: '#fff' })
    .sort(compareLines)
    .map((l) => `<span class="chip" style="--chip-bg:${esc(l.color)};--chip-fg:${esc(l.textColor)}">${esc(l.ref)}</span>`)
    .join('');
}

export async function initSearch(map: MapboxMap): Promise<void> {
  const input = document.getElementById('search-input') as HTMLInputElement | null;
  const list = document.getElementById('search-results');
  if (!input || !list) return;

  const res = await fetch('/data/stops.geojson');
  if (!res.ok) throw new Error(`stops.geojson: ${res.status}`);
  const places = groupStops(((await res.json()) as { features: StopFeature[] }).features);

  let results: Place[] = [];
  let active = -1;

  const render = () => {
    const open = results.length > 0 || input.value.trim() !== '';
    list.hidden = !open;
    input.setAttribute('aria-expanded', String(open));
    list.innerHTML = results.length
      ? results.map((p, i) => `<li role="option" id="search-opt-${i}" data-i="${i}" aria-selected="${i === active}" class="${i === active ? 'active' : ''}">
          <span class="search-name">${p.tram ? `<span class="tram-tag">${t('search.tram')}</span>` : ''}${esc(p.name)}</span>
          <span class="chips">${chips(p.lines)}</span></li>`).join('')
      : `<li class="search-empty">${t('search.empty')}</li>`;
    if (active >= 0) input.setAttribute('aria-activedescendant', `search-opt-${active}`);
    else input.removeAttribute('aria-activedescendant');
  };

  const choose = (p: Place) => {
    input.value = p.name;
    results = [];
    active = -1;
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.blur();
    // Stop placed above the centre so the departures popup below it fits on screen.
    map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 16.5), duration: 1200, offset: [0, -Math.round(window.innerHeight * 0.25)] });
    // Start on no particular side: the popup asks which way you are going.
    openStop(p.id, p.name, [p.lon, p.lat], false);
  };

  input.addEventListener('input', () => {
    results = search(places, input.value);
    active = results.length ? 0 : -1;
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!results.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length;
      render();
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      choose(results[active]);
    } else if (e.key === 'Escape') {
      input.value = '';
      results = [];
      render();
      list.hidden = true;
      input.blur();
    }
  });
  // mousedown (not click) so the choice happens before the input loses focus and the list closes.
  list.addEventListener('mousedown', (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-i]');
    if (!li) return;
    e.preventDefault();
    choose(results[Number(li.dataset.i)]);
  });
  input.addEventListener('blur', () => {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
  });
  input.addEventListener('focus', () => {
    if (input.value.trim()) {
      results = search(places, input.value);
      render();
    }
  });
}
