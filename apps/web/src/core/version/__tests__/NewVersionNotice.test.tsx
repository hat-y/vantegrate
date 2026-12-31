// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CHECK_EVERY_MS, NewVersionNotice } from '../NewVersionNotice';

const fetchMock = vi.fn();
let path: string;
vi.mock('next/navigation', () => ({ usePathname: () => path }));
let served: () => Response;
let visible: DocumentVisibilityState;

const json = (id: string | null) => new Response(JSON.stringify({ id }), { status: 200 });
const notice = () => screen.queryByRole('region', { name: 'Versión nueva' });
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** The person goes back to the tab. */
const comeBack = () =>
  act(async () => {
    visible = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
  });

beforeEach(() => {
  vi.useFakeTimers();
  visible = 'visible';
  path = '/inicio';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible);
  served = () => json('build-1');
  fetchMock.mockReset().mockImplementation(async () => served());
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('NewVersionNotice', () => {
  it('says nothing while the server has the version of the tab', async () => {
    render(<NewVersionNotice buildId="build-1" />);
    await pass(CHECK_EVERY_MS * 2);
    expect(fetchMock).toHaveBeenCalledWith('/api/version', { cache: 'no-store' });
    expect(notice()).toBeNull();
  });

  it('says there is a new one, and never reloads by itself', async () => {
    const reload = vi.fn();
    render(<NewVersionNotice buildId="build-1" reload={reload} />);
    served = () => json('build-2');
    await pass(CHECK_EVERY_MS);
    expect(notice()?.textContent).toContain('Hay una versión nueva');
    expect(screen.getByRole('status').textContent).toContain('Guardá lo que estés escribiendo');
    await pass(CHECK_EVERY_MS * 3);
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('looks when the person comes back to the tab, and not while it is hidden', async () => {
    visible = 'hidden';
    render(<NewVersionNotice buildId="build-1" />);
    served = () => json('build-2');
    await pass(CHECK_EVERY_MS * 3);
    expect(fetchMock).not.toHaveBeenCalled();
    await comeBack();
    expect(notice()).not.toBeNull();
  });

  it('once closed, comes back only for another version', async () => {
    render(<NewVersionNotice buildId="build-1" />);
    served = () => json('build-2');
    await pass(CHECK_EVERY_MS);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar aviso' }));
    await pass(CHECK_EVERY_MS * 2);
    expect(notice()).toBeNull();
    served = () => json('build-3');
    await pass(CHECK_EVERY_MS);
    expect(notice()).not.toBeNull();
  });

  it.each([
    ['the server is restarting', () => new Response('', { status: 502 })],
    ['the answer is the login page', () => new Response('<html>', { status: 200 })],
    ['the version is not known', () => json(null)],
    ['there is no network', () => { throw new TypeError('Failed to fetch'); }],
  ])('says nothing when %s, and keeps looking', async (_, answer) => {
    render(<NewVersionNotice buildId="build-1" />);
    served = answer;
    await pass(CHECK_EVERY_MS);
    expect(notice()).toBeNull();
    served = () => json('build-2');
    await pass(CHECK_EVERY_MS);
    expect(notice()).not.toBeNull();
  });

  // jsdom has no layout: what is pinned is where each screen asks the browser to draw it.
  const shownAt = async (at: string) => {
    path = at;
    render(<NewVersionNotice buildId="build-1" />);
    served = () => json('build-2');
    await pass(CHECK_EVERY_MS);
    return notice()!.className.split(/\s+/);
  };
  const ABOVE_THE_BAR = 'max-md:bottom-[calc(6rem+env(safe-area-inset-bottom))]';

  it.each(['/sellium/chat-console/abc-1', '/arconte/consola/abc-1'])(
    'with a chat open on a phone (%s) it sits over the app header, away from the reply box and the way back',
    async (at) => {
      const classes = await shownAt(at);
      expect(classes).toContain('max-md:top-[env(safe-area-inset-top)]');
      expect(classes).toContain('max-md:bottom-auto');
      // Over the app header, which is z-50 and comes before it.
      expect(classes).toContain('max-md:z-50');
      expect(classes).not.toContain(ABOVE_THE_BAR);
      // The full screen panel of details closes from that same band.
      expect(classes).toContain('max-md:[body:has(aside_[role=tablist])_&]:hidden');
      expect(screen.getByRole('button', { name: 'Actualizar' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Cerrar aviso' }));
      expect(notice()).toBeNull();
    },
  );

  it.each(['/inicio', '/sellium/chat-console', '/arconte/consola', '/sellium/products/abc-1'])(
    'on %s it stays at the bottom, above the bar of a phone',
    async (at) => {
      const classes = await shownAt(at);
      expect(classes).toContain(ABOVE_THE_BAR);
      expect(classes).toContain('bottom-4');
      expect(classes.filter((c) => c.startsWith('max-md:top-'))).toEqual([]);
    },
  );

  it('does not ask when the tab does not know its own version (next dev)', async () => {
    render(<NewVersionNotice buildId={null} />);
    await pass(CHECK_EVERY_MS * 2);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
