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
