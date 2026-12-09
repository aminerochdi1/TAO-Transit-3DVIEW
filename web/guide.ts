import type { Map as MapboxMap } from 'mapbox-gl';
import type { VehiclesResponse } from '../shared/live';
import { chooseMode, dataMode, modeReason, onModeChange, type DataMode } from './mode';
import { saveForOffline, savedAt } from './offline';
import type { NetworkSummary } from './network';
import { announceOpen, foldWhenOtherOpens, isCompact } from './layout';
import { LOCALE, t } from './i18n';

// Map guide card (markup in index.html): fills the line badges from the loaded data and handles collapse.

export function initGuide(): void {
  const guide = document.getElementById('guide');
  const toggle = document.getElementById('guide-toggle');
  if (!guide || !toggle) return;

  const setCollapsed = (collapsed: boolean) => {
    guide.classList.toggle('collapsed', collapsed);
    toggle.textContent = collapsed ? '+' : '−';
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = t(collapsed ? 'guide.show' : 'guide.hide');
  };
  // Phones and short screens: start as a small pill so the map stays visible.
  if (isCompact()) setCollapsed(true);
  toggle.addEventListener('click', () => {
    const collapse = !guide.classList.contains('collapsed');
    setCollapsed(collapse);
    if (!collapse) announceOpen('guide');
  });
  foldWhenOtherOpens('guide', () => setCollapsed(true), { shortDesktop: true });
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
  if (bus) bus.textContent = t('guide.busLines', { n: summary.busLines });
}

// "Live vehicles" row: how many are running and how fresh the server's copy of the feed is.
export function showLiveStatus(r: VehiclesResponse): void {
  const el = document.getElementById('guide-live');
  if (!el) return;
  const trams = r.vehicles.filter((v) => v.mode === 'tram').length;
  const buses = r.vehicles.length - trams;
  el.textContent = r.vehicles.length ? t('live.count', { trams, buses }) : t(r.error ? (r.source === 'timetable' ? 'live.noTimetable' : 'live.feedDown') : 'live.none');
  el.classList.toggle('error', !r.vehicles.length && !!r.error);
  const age = r.feedTime ? Math.round(Date.now() / 1000 - r.feedTime) : undefined;
  el.title = r.source === 'timetable'
    ? [t('live.fromTimetable'), r.error].filter(Boolean).join(' · ')
    : [r.error, age !== undefined ? t('live.feedAge', { s: age }) : undefined].filter(Boolean).join(' · ');
}

// Data switch (Live / Timetable) and its status line.
export function initModeSwitch(): void {
  const group = document.getElementById('mode-switch');
  const status = document.getElementById('mode-status');
  const dot = document.getElementById('data-dot');
  const label = document.getElementById('guide-live-label');
  if (!group) return;
  const render = () => {
    for (const b of group.querySelectorAll<HTMLButtonElement>('button[data-mode]')) {
      b.setAttribute('aria-pressed', String(b.dataset.mode === dataMode()));
    }
    const reason = modeReason();
    dot?.classList.toggle('on', dataMode() === 'live');
    if (label) label.textContent = t(dataMode() === 'live' ? 'guide.live' : 'guide.scheduled');
    if (status) {
      status.textContent =
        reason === 'no-internet' ? t('mode.noInternet')
          : reason === 'live-down' ? t('mode.liveDown')
            : '';
      status.classList.toggle('error', reason === 'no-internet' || reason === 'live-down');
    }
  };
  group.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-mode]');
    if (b) chooseMode(b.dataset.mode as DataMode);
  });
  onModeChange(render);
  render();
}

// "Save for offline" button with progress.
export function initSaveOffline(map: MapboxMap): void {
  const button = document.getElementById('save-offline') as HTMLButtonElement | null;
  const status = document.getElementById('offline-status');
  if (!button || !status) return;
  const mb = (bytes: number) => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;
  const showSaved = () => {
    const at = savedAt();
    status.textContent = at ? t('offline.saved', { date: new Date(at).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' }) }) : '';
    button.textContent = t(at ? 'offline.update' : 'offline.save');
  };
  if (!('serviceWorker' in navigator)) {
    button.disabled = true;
    status.textContent = t('offline.unsupported');
    return;
  }
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.classList.remove('error');
    try {
      const result = await saveForOffline(map, (p) => {
        status.textContent = `${Math.round((p.done / p.total) * 100)}% · ${mb(p.bytes)}`;
      });
      showSaved();
      status.textContent += ` · ${mb(result.bytes)}${result.failed ? ` · ${t('offline.missing', { n: result.failed })}` : ''}`;
      status.title = result.failedUrls.join('\n');
    } catch (err) {
      status.textContent = t('offline.notSaved', { error: (err as Error).message });
      status.classList.add('error');
    } finally {
      button.disabled = false;
    }
  });
  showSaved();
}
