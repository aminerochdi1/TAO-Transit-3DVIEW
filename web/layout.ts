// Screen-size helpers shared by the floating panels (same breakpoint as the phone rules in style.css).

const COMPACT = '(max-width: 640px), (max-height: 560px)';
export const isCompact = (): boolean => matchMedia(COMPACT).matches;
// Runs fn when the screen crosses the phone breakpoint (rotation, window resize).
export const onCompactChange = (fn: () => void): void => matchMedia(COMPACT).addEventListener('change', fn);

// On small screens only one floating panel is open at a time: opening one (or starting a ride)
// tells the others to fold away.
type Panel = 'guide' | 'lines' | 'ride';
const EVENT = 'tao:panel-open';

export function announceOpen(panel: Panel): void {
  document.dispatchEvent(new CustomEvent<Panel>(EVENT, { detail: panel }));
}

// fold() runs when another panel opens on a small screen. shortDesktop: also on desktop windows under
// 760 px tall (guide and line filter). always: those panels fold it on every screen size.
export function foldWhenOtherOpens(panel: Panel, fold: () => void, opts: { shortDesktop?: boolean; always?: Panel[] } = {}): void {
  document.addEventListener(EVENT, (e) => {
    const other = (e as CustomEvent<Panel>).detail;
    if (other === panel) return;
    if (isCompact() || (opts.shortDesktop && window.innerHeight < 760) || opts.always?.includes(other)) fold();
  });
}
