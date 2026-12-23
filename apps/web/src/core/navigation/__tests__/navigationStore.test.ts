// Navigation store: fail-closed on the first load; a failed REFRESH retries with
// backoff (2 retries) before it gives up with a Spanish error. Only fetch is stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavigationDto } from '@vantegrate/api-types';
import {
  NAVIGATION_ERROR_MESSAGE,
  ensureNavigationLoaded,
  getNavigationSnapshot,
  invalidateNavigation,
  refreshNavigation,
  resetNavigationStore,
} from '../navigationStore';

const dto = (slug: string): NavigationDto => ({
  apps: [
    {
      slug,
      label: slug,
      sortOrder: 1,
      tabs: [{ slug: 't', label: 'T', componentKey: 'K', config: {}, sortOrder: 1, defaultOn: true }],
    },
  ],
});

const ok = (b: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => b });
const down = () => Promise.resolve({ ok: false, status: 503, json: async () => ({}) });

let fetchMock: ReturnType<typeof vi.fn>;
function stub(...answers: Array<() => Promise<unknown>>): void {
  let i = 0;
  fetchMock = vi.fn(() => (answers[Math.min(i++, answers.length - 1)] as () => Promise<unknown>)());
  vi.stubGlobal('fetch', fetchMock);
}
const slugs = () => getNavigationSnapshot().apps.map((a) => a.NAME);

beforeEach(() => {
  vi.useFakeTimers();
  resetNavigationStore();
});
afterEach(() => {
  resetNavigationStore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('navigation store failures', () => {
  it('first load failure is fail-closed with a Spanish error and no retry', async () => {
    stub(down);
    await ensureNavigationLoaded();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const snap = getNavigationSnapshot();
    expect(snap.status).toBe('error');
    expect(snap.apps).toEqual([]);
    expect(snap.error?.message).toBe(NAVIGATION_ERROR_MESSAGE);
    expect(NAVIGATION_ERROR_MESSAGE).toBe('No se pudo cargar la navegación.');
  });

  it('a refresh that fails once recovers on retry and never empties the launcher meanwhile', async () => {
    stub(() => ok(dto('ventas')), down, () => ok(dto('compras')));
    await ensureNavigationLoaded();
    expect(getNavigationSnapshot().apps).toHaveLength(1);

    const refreshing = refreshNavigation();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(2); // the failed attempt
    expect(getNavigationSnapshot().status).toBe('ready');
    expect(getNavigationSnapshot().apps).toHaveLength(1); // still the previous apps
    await vi.advanceTimersByTimeAsync(10_000);
    await refreshing;

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const snap = getNavigationSnapshot();
    expect(snap.status).toBe('ready');
    expect(snap.error).toBeNull();
    expect(JSON.stringify(snap.apps)).toContain('compras');
  });

  it('a refresh that keeps failing retries twice, then fails closed with the Spanish error', async () => {
    stub(() => ok(dto('ventas')), down);
    await ensureNavigationLoaded();

    const refreshing = refreshNavigation();
    await vi.advanceTimersByTimeAsync(60_000);
    await refreshing;

    expect(fetchMock).toHaveBeenCalledTimes(1 + 3); // first load + attempt + 2 retries
    const snap = getNavigationSnapshot();
    expect(snap.status).toBe('error');
    expect(snap.apps).toEqual([]);
    expect(snap.error?.message).toBe(NAVIGATION_ERROR_MESSAGE);
  });

  it('after the error the next ensure loads again', async () => {
    stub(down, () => ok(dto('ventas')));
    await ensureNavigationLoaded();
    expect(getNavigationSnapshot().status).toBe('error');
    await ensureNavigationLoaded();
    expect(getNavigationSnapshot().status).toBe('ready');
    expect(getNavigationSnapshot().error).toBeNull();
    expect(slugs()).toHaveLength(1);
  });

  it('concurrent callers during the retries share one load', async () => {
    stub(() => ok(dto('ventas')), down, down, down);
    await ensureNavigationLoaded();
    const a = refreshNavigation();
    const b = refreshNavigation();
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all([a, b]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe('invalidation after a change in Setup', () => {
  it('does not ask for a menu nobody has loaded', async () => {
    stub(() => ok(dto('ventas')));
    await invalidateNavigation();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads again even while a read from before the change is in flight', async () => {
    let release: (v: unknown) => void = () => {};
    stub(
      () => new Promise((resolve) => (release = resolve)),
      () => ok(dto('compras')),
    );
    const before = ensureNavigationLoaded();
    await invalidateNavigation();
    release({ ok: true, status: 200, json: async () => dto('ventas') });
    await before;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(getNavigationSnapshot().apps)).toContain('compras');
  });
});
