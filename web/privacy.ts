import type { IControl } from 'mapbox-gl';
import { LANG, t } from './i18n';

// Privacy: links to the privacy page in the current language, and a one-time notice on the first visit
// (information, not a consent request: nothing optional is collected; see /fr/confidentialite).

const KEY = 'tao.privacyNotice';
export const PRIVACY_URL = LANG === 'fr' ? '/fr/confidentialite' : '/en/privacy';

export function initPrivacy(): void {
  for (const a of document.querySelectorAll<HTMLAnchorElement>('a[data-privacy]')) a.href = PRIVACY_URL;

  let seen = false;
  try {
    seen = localStorage.getItem(KEY) === '1';
  } catch {
    /* storage blocked: show it */
  }
  if (seen) return;

  const box = document.createElement('div');
  box.id = 'privacy-notice';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', t('privacy.title'));
  box.innerHTML = `<p></p><div class="privacy-actions"><a class="pill" href="${PRIVACY_URL}"></a><button type="button" class="pill primary"></button></div>`;
  box.querySelector('p')!.textContent = t('privacy.notice');
  box.querySelector('a')!.textContent = t('privacy.more');
  const ok = box.querySelector('button')!;
  ok.textContent = t('privacy.ok');
  ok.addEventListener('click', () => {
    try {
      localStorage.setItem(KEY, '1');
    } catch {
      /* storage blocked: it shows again next time */
    }
    box.remove();
  });
  document.body.appendChild(box);
}

// Map button (with the zoom and location buttons): opens the privacy page.
export class PrivacyControl implements IControl {
  private box?: HTMLElement;
  onAdd(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'mapboxgl-ctrl mapboxgl-ctrl-group';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'privacy-ctrl';
    b.title = t('privacy.title');
    b.setAttribute('aria-label', t('privacy.title'));
    // Shield outline with a tick.
    b.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 3l7 3v5c0 4.6-3 8.4-7 10-4-1.6-7-5.4-7-10V6l7-3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8.8 12.2l2.2 2.2 4.2-4.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    b.addEventListener('click', () => (location.href = PRIVACY_URL));
    box.appendChild(b);
    this.box = box;
    return box;
  }
  onRemove(): void {
    this.box?.remove();
  }
}
