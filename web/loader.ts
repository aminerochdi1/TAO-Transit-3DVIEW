// Hides the #loader overlay (defined in index.html) once every task has finished.
const MIN_VISIBLE_MS = 1200; // show at least one fill cycle, avoids a flash on fast loads
const MAX_WAIT_MS = 20_000; // never block the page forever if something hangs

export async function hideLoaderWhenReady(tasks: Promise<unknown>[]): Promise<void> {
  const loader = document.getElementById('loader');
  if (!loader) return;

  const timeout = new Promise<void>((resolve) => setTimeout(resolve, MAX_WAIT_MS));
  await Promise.race([Promise.allSettled(tasks), timeout]);

  const elapsed = performance.now();
  if (elapsed < MIN_VISIBLE_MS) {
    await new Promise((resolve) => setTimeout(resolve, MIN_VISIBLE_MS - elapsed));
  }

  loader.classList.add('done');
  loader.addEventListener('transitionend', () => loader.remove(), { once: true });
}
