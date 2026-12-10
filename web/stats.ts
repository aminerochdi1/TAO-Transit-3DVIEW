import { LANG } from './i18n';

// Anonymous visit statistics (see the privacy page): one "visit" when the map opens, the time it
// stays on screen, and which features are used. The server only adds these to daily totals; no
// identifier is sent or stored. Sent with navigator.sendBeacon (does not slow the page, survives
// closing it). Not sent when offline or in development without a server.

type NetworkInfo = { type?: string };

function send(path: string, data: Record<string, unknown>): void {
  if (!navigator.onLine) return;
  const body = JSON.stringify(data);
  try {
    if (navigator.sendBeacon?.(path, body)) return;
  } catch {
    /* fall back below */
  }
  void fetch(path, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => undefined);
}

export function trackFeature(name: 'ride' | 'alert' | 'offline'): void {
  send('/api/stats/event', { name });
}

export function initStats(): void {
  // Connection type: only some browsers tell (Chrome on Android): wifi, cellular...
  const net = (navigator as Navigator & { connection?: NetworkInfo }).connection?.type;
  send('/api/stats/visit', { lang: LANG, ...(net ? { net } : {}) });

  // Time on screen: counted while the page is visible, reported each time it is hidden or closed.
  let shownAt = document.visibilityState === 'visible' ? performance.now() : undefined;
  let first = true;
  const report = () => {
    if (shownAt === undefined) return;
    const s = (performance.now() - shownAt) / 1000;
    shownAt = undefined;
    if (s < 1) return;
    send('/api/stats/time', { s: Math.round(s), first });
    first = false;
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') shownAt ??= performance.now();
    else report();
  });
  addEventListener('pagehide', report);
}
