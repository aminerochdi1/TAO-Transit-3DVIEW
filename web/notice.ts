// Small message at the top of the map; closes by itself or when tapped.
const NOTICE_MS = 8000;

export function showNotice(text: string, ms = NOTICE_MS): void {
  let el = document.getElementById('map-notice');
  if (!el) {
    el = document.createElement('div');
    el.id = 'map-notice';
    el.setAttribute('role', 'alert');
    el.addEventListener('click', () => el!.classList.remove('show'));
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(Number(el.dataset.timer));
  el.dataset.timer = String(setTimeout(() => el!.classList.remove('show'), ms));
}
