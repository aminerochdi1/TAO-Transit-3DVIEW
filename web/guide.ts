import type { VehiclesResponse } from '../shared/live';
import type { NetworkSummary } from './network';

// Map guide card (markup in index.html): fills the line badges from the loaded data and handles collapse.

export function initGuide(): void {
  const guide = document.getElementById('guide');
  const toggle = document.getElementById('guide-toggle');
  if (!guide || !toggle) return;

  toggle.addEventListener('click', () => {
    const collapsed = guide.classList.toggle('collapsed');
    toggle.textContent = collapsed ? '+' : '−';
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = collapsed ? 'Show the map guide' : 'Hide the map guide';
  });
}

export function fillGuide(summary: NetworkSummary): void {
  const trams = document.getElementById('guide-trams');
  if (trams) {
    trams.replaceChildren(
      ...summary.trams.map((t) => {
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.textContent = t.ref;
        chip.style.setProperty('--chip-bg', t.color);
        chip.style.setProperty('--chip-fg', t.textColor);
        return chip;
      }),
    );
  }
  const bus = document.getElementById('guide-bus-count');
  if (bus) bus.textContent = `${summary.busLines} lines`;
}

// "Live vehicles" row: how many are running and how fresh the server's copy of the feed is.
export function showLiveStatus(r: VehiclesResponse): void {
  const el = document.getElementById('guide-live');
  if (!el) return;
  const trams = r.vehicles.filter((v) => v.mode === 'tram').length;
  const buses = r.vehicles.length - trams;
  el.textContent = r.vehicles.length ? `${trams} tram · ${buses} bus` : r.error ? 'feed down' : 'none now';
  el.classList.toggle('error', !r.vehicles.length && !!r.error);
  const age = r.feedTime ? Math.round(Date.now() / 1000 - r.feedTime) : undefined;
  el.title = [r.error, age !== undefined ? `Feed updated ${age} s ago` : undefined].filter(Boolean).join(' · ');
}
