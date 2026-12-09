import type { ExpressionSpecification, FilterSpecification, Map as MapboxMap } from 'mapbox-gl';
import { LINE_LAYERS, STOP_LAYERS, type NetworkSummary } from './network';
import { announceOpen, foldWhenOtherOpens } from './layout';
import { t } from './i18n';

// Line filter: show or hide each TAO line (routes, their stops, their vehicles).
// Panel markup in index.html (#lines-panel). The hidden lines are remembered in this browser.

export const VEHICLES_LAYER = 'tao-vehicles';
const STORAGE_KEY = 'tao.hiddenLines';

const hidden = new Set<string>(loadHidden());
let allLines: { ref: string; mode: 'tram' | 'bus' }[] = [];
let mapRef: MapboxMap | undefined;

function loadHidden(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function saveHidden(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...hidden]));
  } catch {
    // storage unavailable (private mode): the filter just is not remembered
  }
}

export const isLineVisible = (ref: string): boolean => !hidden.has(ref);

const visibleRefs = (): string[] => allLines.map((l) => l.ref).filter(isLineVisible);

// `['get', prop]` is one of the visible lines. Undefined when nothing is hidden (no filter needed).
function lineMatch(prop: string): ExpressionSpecification | undefined {
  if (!allLines.some((l) => hidden.has(l.ref))) return undefined;
  return ['in', ['get', prop], ['literal', visibleRefs()]];
}

// Stops keep a space-separated `lines` list ("11 45"): visible if any of its lines is visible.
function stopMatch(): ExpressionSpecification | undefined {
  if (!allLines.some((l) => hidden.has(l.ref))) return undefined;
  const padded: ExpressionSpecification = ['concat', ' ', ['get', 'lines'], ' '];
  const refs = visibleRefs();
  return refs.length ? ['any', ...refs.map((r): ExpressionSpecification => ['in', ` ${r} `, padded])] : ['==', 1, 0];
}

const both = (a?: ExpressionSpecification, b?: ExpressionSpecification): FilterSpecification | null =>
  a && b ? ['all', a, b] : (a ?? b ?? null);

export function applyLineFilter(map: MapboxMap | undefined = mapRef): void {
  if (!map) return;
  const lines = lineMatch('ref');
  for (const [id, base] of Object.entries(LINE_LAYERS)) {
    if (map.getLayer(id)) map.setFilter(id, both(base, lines));
  }
  const stops = stopMatch();
  for (const id of STOP_LAYERS) if (map.getLayer(id)) map.setFilter(id, stops ?? null);
  if (map.getLayer(VEHICLES_LAYER)) map.setFilter(VEHICLES_LAYER, lineMatch('line') ?? null);
  renderPanel();
}

function setHidden(refs: string[]): void {
  hidden.clear();
  for (const r of refs) hidden.add(r);
  saveHidden();
  applyLineFilter();
}

export function showOnlyLine(ref: string): void {
  setHidden(allLines.filter((l) => l.ref !== ref).map((l) => l.ref));
}

function renderPanel(): void {
  const count = document.getElementById('lines-count');
  if (count) count.textContent = `${visibleRefs().length}/${allLines.length}`;
  for (const chip of document.querySelectorAll<HTMLButtonElement>('#lines-panel .chip[data-ref]')) {
    const on = isLineVisible(chip.dataset.ref!);
    chip.classList.toggle('off', !on);
    chip.setAttribute('aria-pressed', String(on));
  }
}

export function initLineFilter(map: MapboxMap, summary: NetworkSummary): void {
  mapRef = map;
  allLines = summary.lines;
  const panel = document.getElementById('lines-panel');
  const toggle = document.getElementById('lines-toggle');
  if (!panel || !toggle) return;

  const makeChips = (mode: 'tram' | 'bus', containerId: string) => {
    document.getElementById(containerId)?.replaceChildren(
      ...summary.lines.filter((l) => l.mode === mode).map((l) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'chip';
        chip.dataset.ref = l.ref;
        chip.textContent = l.ref;
        chip.title = l.name;
        chip.style.setProperty('--chip-bg', l.color);
        chip.style.setProperty('--chip-fg', l.textColor);
        return chip;
      }),
    );
  };
  makeChips('tram', 'lines-trams');
  makeChips('bus', 'lines-bus');

  panel.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement).closest('button');
    if (!target) return;
    const ref = target.dataset.ref;
    const act = target.dataset.act;
    if (ref) {
      if (hidden.has(ref)) hidden.delete(ref);
      else hidden.add(ref);
      saveHidden();
      applyLineFilter();
    } else if (act === 'all') setHidden([]);
    else if (act === 'none') setHidden(allLines.map((l) => l.ref));
    else if (act === 'tram' || act === 'bus') setHidden(allLines.filter((l) => l.mode !== act).map((l) => l.ref));
  });

  const setCollapsed = (collapsed: boolean) => {
    panel.classList.toggle('collapsed', collapsed);
    toggle.textContent = collapsed ? '+' : '−';
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = t(collapsed ? 'lines.show' : 'lines.hide');
  };
  toggle.addEventListener('click', () => {
    const collapse = !panel.classList.contains('collapsed');
    setCollapsed(collapse);
    if (!collapse) announceOpen('lines');
  });
  // Starting a ride folds the line filter on every screen: the ride bar sits where the open filter would be.
  foldWhenOtherOpens('lines', () => setCollapsed(true), { shortDesktop: true, always: ['ride'] });

  applyLineFilter(map);
}
