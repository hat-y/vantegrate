/**
 * The frame of Setup (menu of sections, company name and logo) is rendered by the server. A change
 * that it shows announces itself here and `SetupShell` asks the router to paint it again.
 */

const EVENT = 'setup:shell-stale';

export function announceShellStale(): void {
  window.dispatchEvent(new Event(EVENT));
}

export function onShellStale(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
